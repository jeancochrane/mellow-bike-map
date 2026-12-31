#!/bin/sh
# Fail if any object ID in an OSM file is too large for osmconvert's ID hash
# tables. osmconvert stores one bit per ID in fixed-size tables and silently
# wraps IDs that don't fit, which can corrupt bbox extracts.
#
# Usage: check-osm-id-range.sh INPUT_FILE HASH_MEMORY
#   HASH_MEMORY is osmconvert's --hash-memory value: NODE_MIB-WAY_MIB-RELATION_MIB
set -eu

input=$1
hash_memory=$2

node_mib=$(echo "$hash_memory" | cut -d- -f1)
way_mib=$(echo "$hash_memory" | cut -d- -f2)
relation_mib=$(echo "$hash_memory" | cut -d- -f3)

# Each MiB of hash table holds one bit for each of 8 * 1024 * 1024 IDs
ids_per_mib=8388608

status=0

check() {
    type=$1
    mib=$2

    # osmconvert caps each table at 4000 MiB
    if [ "$mib" -gt 4000 ]; then
        mib=4000
    fi

    max_id=$(osmium fileinfo --extended --get "data.maxid.$type" "$input")
    capacity=$((mib * ids_per_mib))
    echo "$type: max ID $max_id, osmconvert hash capacity $capacity"

    if [ "$max_id" -ge "$capacity" ]; then
        echo "ERROR: max $type ID $max_id is too large for osmconvert's hash" \
            "table; increase OSMCONVERT_HASH_MEMORY in the Makefile" >&2
        status=1
    fi
}

check nodes "$node_mib"
check ways "$way_mib"
check relations "$relation_mib"

exit $status
