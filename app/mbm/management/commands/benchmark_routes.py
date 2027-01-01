import hashlib
import json
import platform
import statistics
import time
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

import django
from django.core.management.base import BaseCommand, CommandError

from mbm import views

DEFAULT_ROUTES_FILE = Path(__file__).resolve().parents[2] / 'benchmark' / 'routes.json'


def fingerprint(route_geojson):
    """Hash the parts of a route response that define the route itself, so
    that two runs can be compared for changes in routing behavior."""
    canonical = json.dumps(
        {
            'distance': route_geojson['properties']['distance'],
            'features': [
                [
                    feature['properties']['name'],
                    feature['properties']['type'],
                    feature['geometry'],
                ]
                for feature in route_geojson['features']
            ],
        },
        sort_keys=True,
    )
    return hashlib.sha256(canonical.encode()).hexdigest()[:16]


def percentile(values, pct):
    values = sorted(values)
    idx = min(len(values) - 1, round(pct / 100 * (len(values) - 1)))
    return values[idx]


class Command(BaseCommand):
    help = (
        'Run a fixed set of routes through the routing API, recording timings '
        'and a fingerprint of each route. Use --compare to check a run against '
        'a previous baseline for regressions in speed or routing behavior.'
    )

    def add_arguments(self, parser):
        parser.add_argument(
            '--routes', type=Path, default=DEFAULT_ROUTES_FILE,
            help='JSON file of {name, source, target} objects, with "lat,lng" coordinates',
        )
        parser.add_argument(
            '--repeat', type=int, default=3,
            help='Number of timed runs per route (default: 3)',
        )
        parser.add_argument(
            '--base-url',
            help=(
                'Benchmark a running server over HTTP (e.g. https://mellowbikemap.com) '
                'instead of calling the routing code in-process'
            ),
        )
        parser.add_argument('--output', type=Path, help='Write results to this JSON file')
        parser.add_argument('--compare', type=Path, help='Baseline results JSON file to compare against')
        parser.add_argument(
            '--only', nargs='+', metavar='NAME',
            help='Only run the routes with these names',
        )

    def handle(self, *args, **options):
        if options['repeat'] < 1:
            raise CommandError('--repeat must be at least 1')

        routes = json.loads(options['routes'].read_text())
        if options['only']:
            routes = [r for r in routes if r['name'] in options['only']]
            if not routes:
                raise CommandError('No routes matched --only')

        get_route = (
            self._http_route_getter(options['base_url'])
            if options['base_url'] else self._route_in_process
        )

        results = []
        for route in routes:
            result = self._benchmark_route(route, get_route, options['repeat'])
            results.append(result)
            if result['error']:
                status = f"ERROR: {result['error']}"
            else:
                status = f"{result['median_ms']:>9.1f} ms  {result['distance']:>11}  {result['fingerprint']}"
            self.stdout.write(f"{route['name']:<45} {status}")

        output = {
            'metadata': {
                'created_at': datetime.now(timezone.utc).isoformat(),
                'mode': 'http' if options['base_url'] else 'in-process',
                'base_url': options['base_url'],
                'repeat': options['repeat'],
                'python_version': platform.python_version(),
                'django_version': django.get_version(),
            },
            'results': results,
        }
        self._write_summary(results)

        if options['output']:
            options['output'].write_text(json.dumps(output, indent=2) + '\n')
            self.stdout.write(f"\nWrote results to {options['output']}")

        if options['compare']:
            baseline = json.loads(options['compare'].read_text())
            mismatches = self._write_comparison(baseline['results'], results)
            if mismatches:
                raise CommandError(f'{mismatches} route(s) differ from the baseline')

    def _route_in_process(self, source, target):
        view = views.Route()
        source_vertex_id = view.get_nearest_vertex_id(source.split(','))
        target_vertex_id = view.get_nearest_vertex_id(target.split(','))
        return view.get_route(source_vertex_id, target_vertex_id)

    def _http_route_getter(self, base_url):
        endpoint = base_url.rstrip('/') + '/api/route/'

        def get_route(source, target):
            query = urllib.parse.urlencode({'source': source, 'target': target})
            with urllib.request.urlopen(f'{endpoint}?{query}', timeout=120) as response:
                return json.load(response)['route']

        return get_route

    def _benchmark_route(self, route, get_route, repeat):
        result = {
            'name': route['name'],
            'source': route['source'],
            'target': route['target'],
            'fingerprint': None,
            'distance': None,
            'num_segments': None,
            'timings_ms': [],
            'median_ms': None,
            'error': None,
        }
        for _ in range(repeat):
            start = time.perf_counter()
            try:
                route_geojson = get_route(route['source'], route['target'])
            except Exception as exc:
                result['error'] = f'{type(exc).__name__}: {exc}'
                return result
            result['timings_ms'].append(round((time.perf_counter() - start) * 1000, 1))

        result['fingerprint'] = fingerprint(route_geojson)
        result['distance'] = route_geojson['properties']['distance']
        result['num_segments'] = len(route_geojson['features'])
        result['median_ms'] = statistics.median(result['timings_ms'])
        return result

    def _write_summary(self, results):
        medians = [r['median_ms'] for r in results if r['median_ms'] is not None]
        errors = sum(1 for r in results if r['error'])
        self.stdout.write('')
        if medians:
            self.stdout.write(
                f'{len(medians)} routes: p50 {percentile(medians, 50):.1f} ms, '
                f'p95 {percentile(medians, 95):.1f} ms, '
                f'max {max(medians):.1f} ms, total {sum(medians) / 1000:.1f} s'
            )
        if errors:
            self.stdout.write(self.style.WARNING(f'{errors} route(s) failed'))

    def _write_comparison(self, baseline_results, results):
        baseline_by_name = {r['name']: r for r in baseline_results}
        mismatches = 0
        ratios = []
        self.stdout.write('\nComparison with baseline:')
        for result in results:
            baseline = baseline_by_name.get(result['name'])
            if baseline is None:
                self.stdout.write(f"{result['name']:<45} not in baseline")
                continue
            same = (
                result['fingerprint'] == baseline['fingerprint']
                and result['error'] == baseline['error']
            )
            if not same:
                mismatches += 1
            timing = ''
            if result['median_ms'] and baseline['median_ms']:
                ratio = result['median_ms'] / baseline['median_ms']
                ratios.append(ratio)
                timing = f"{baseline['median_ms']:>9.1f} -> {result['median_ms']:>9.1f} ms ({ratio:.2f}x)"
            label = 'same' if same else self.style.ERROR(
                f"DIFFERENT ({baseline['distance']} -> {result['distance']})"
            )
            self.stdout.write(f"{result['name']:<45} {timing}  {label}")
        if ratios:
            self.stdout.write(f'\nMedian time ratio vs. baseline: {statistics.median(ratios):.2f}x')
        self.stdout.write(f'{mismatches} route(s) differ from the baseline')
        return mismatches
