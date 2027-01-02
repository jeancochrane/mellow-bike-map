.PHONY: all
all: db/import/mellowroute.fixture db/import/chicago.table

# Delete a target if its recipe fails, so a failed check doesn't leave behind
# a bad file that make considers up to date
.DELETE_ON_ERROR:

# Bounding box: west,south,east,north
CHICAGO_BBOX = -87.8558,41.6229,-87.5085,42.0488

# Bump osmconvert hash table size. osmconvert tracks entity IDs in fixed-size
# bitmaps with 8 IDs per byte (in MB). The config string specifies bitmap size
# following the format `nodes-ways-relations`. The default configuration
# (1200-150-10) can store roughly 9.6B nodes and 1.2B ways before IDs overflow,
# in which case ways from outside the bbox will slip through with unresolvable
# node refs. OSM has IDs that exceed this limit, so to avoid collisions, we
# double the default size of the bitmaps. For more background, see the
# `osmconvert --help` docs
OSMCONVERT_HASH_MEMORY = 2400-300-30

# OSM tags for ways we should drop during the filter step, even if they match
# the `keep` filter, since the presence of one of these tags is enough to give
# us confidence that the way is not routable. We only drop ways and not nodes
# because a dropped node referenced by a kept way leaves a dangling ref, which
# osm2pgrouting can silently resolve to an unrelated node, producing bogus edges
# due to this bug in osm2pgrouting versions older than 3.0.0:
# https://github.com/pgRouting/osm2pgrouting/issues/244
OSM_DROP_FILTER = building= amenity= shop= tourism= leisure= landuse= natural= power= waterway=

# Load Django fixtures
db/import/%.fixture: app/mbm/fixtures/%.json
	(cd app && python manage.py loaddata $*) && touch $@

# Import the filtered OSM data into pgRouting tables using osm2pgrouting CLI.
# Also make one-way streets with `oneway:bicycle=no` bidirectional for bikes,
# which is a known data problem
db/import/chicago.table: db/raw/chicago-filtered.osm
	osm2pgrouting -f $< -c /usr/local/share/osm2pgrouting/mapconfig_for_bicycles.xml --prefix chicago_ --addnodes --tags --clean \
	              -d mbm -U postgres -h postgres -W postgres && \
	PGPASSWORD=postgres psql -U postgres -h postgres -d mbm -c " \
		CREATE INDEX ON chicago_ways(osm_id); \
		CREATE INDEX ON chicago_ways(source); \
		CREATE INDEX ON chicago_ways(target); \
		UPDATE chicago_ways SET one_way = 2, oneway = 'NO', reverse_cost = cost \
		FROM osm_ways \
		WHERE osm_ways.osm_id = chicago_ways.osm_id \
		AND osm_ways.tags @> 'oneway:bicycle => no';" && \
	touch $@

# Filter an OSM extract for only relevant nodes and ways using an area bbox
# and tag filters.
#
# Check that IDs fit osmconvert's hash tables before extracting, and that every
# way's nodes are present afterwards, since osm2pgrouting versions before 3 can
# silently resolve missing nodes to unrelated ones due to this bug:
# https://github.com/pgRouting/osm2pgrouting/issues/244
#
# Relations are dropped during extraction, before osmfilter can pull in their
# member ways. This is safe because the app doesn't use relations, and it's
# especially useful because osm2pgrouting copies the routing class of pedestrian
# area relations onto their member ways, and its unchecked lookup resolves
# missing members to unrelated ways, which then get the wrong class too
# (this is the same bug as described in the link above)
db/raw/chicago-filtered.osm: db/raw/illinois-latest.osm.pbf
	db/scripts/check-osm-id-range.sh $< $(OSMCONVERT_HASH_MEMORY) && \
	osmconvert $< \
		-b=$(CHICAGO_BBOX) \
		--hash-memory=$(OSMCONVERT_HASH_MEMORY) \
		--drop-broken-refs \
		--drop-relations \
		-o=db/raw/chicago.o5m && \
	osmfilter db/raw/chicago.o5m \
		--keep="highway= bicycle= cycleway=" \
		--drop-ways="$(OSM_DROP_FILTER)" \
		--drop-author --drop-version \
		-o=$@ && \
	rm db/raw/chicago.o5m && \
	osmium check-refs --check-relations $@

# Download a raw extract of Illinois OSM data
db/raw/illinois-latest.osm.pbf:
	curl -fL --retry 5 -A mellow-bike-map -o $@ \
		https://download.geofabrik.de/north-america/us/illinois-latest.osm.pbf
