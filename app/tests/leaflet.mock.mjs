export default {
  Marker: { prototype: { options: {} } },
  divIcon: options => options,
  geoJSON: data => ({
    data,
    addTo(map) {
      map.addLayer(this)
      return this
    },
    getBounds: () => []
  })
}
