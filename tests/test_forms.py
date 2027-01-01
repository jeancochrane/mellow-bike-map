from mbm.forms import MellowRouteMultipleChoiceWidget


def test_multiple_choice_widget_renders_geojson_features():
    geom = '{"type": "LineString", "coordinates": [[-87.6, 41.8], [-87.7, 41.9]]}'
    widget = MellowRouteMultipleChoiceWidget(
        choices=[('123', '123')],
        geoms={'123': geom},
    )
    context = widget.get_context('ways', ['123'], {})
    assert context['widget']['optgroups'][0][1][0]['selected']
    assert widget.get_features() == [{
        'type': 'Feature',
        'geometry': {'type': 'LineString', 'coordinates': [[-87.6, 41.8], [-87.7, 41.9]]},
        'properties': {'id': '123'},
    }]
