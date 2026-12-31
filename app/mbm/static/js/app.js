import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import 'leaflet.gridlayer.googlemutant';
import { Spinner } from 'spin.js';
import 'spin.js/spin.css';

import UserLocations from './userlocations.js';
import autocomplete from './autocomplete.js';
import Geolocation from './geolocation.js';
import { getUserPreferences, saveUserPreferences } from './storage.js';
// The App class holds top level state and map related methods that other modules
// need to call, for example to update the position of markers.
export default class App {
  constructor(routeListUrl, routeUrl, fromAddress = '', toAddress = '') {
    this.routeListUrl = routeListUrl
    this.routeUrl = routeUrl
    this.fromAddress = fromAddress
    this.toAddress = toAddress

    // Turn off bounding box display by default. Use the URL param to override
    // this behavior
    this.showBbox = false

    // The layer that displays the route between the source and target locations
    this.directionsRouteLayer = null
    // The in-flight route request, if any. Response handlers compare against
    // this to tell whether their request is still the current one
    this.directionsRequest = null

    // The layer that displays the calm routes on the map: "off-street bike paths", "mellow streets", and "main streets, often with bike lanes"
    this.calmRoutesLayer = null
    this.calmRoutesData = null

    this.markers = { 'source': null, 'target': null }

    this.routeTypes = {
      'path': {
        color: '#e17fa8',
        description: 'Off-street bike paths (very calm)',
        visible: true,
        legend: true
      },
      'street': {
        color: '#77b7a2',
        description: 'Mellow streets (calm)',
        visible: true,
        legend: true
      },
      'route': {
        color: '#e18a7e',
        description: 'Main streets, often with bike lanes (less calm)',
        visible: true,
        legend: true
      },
      'bbox': {
        color: 'blue',
        description: 'Bounding box',
        visible: false,
        legend: false
      }
    }
    this.sourceLocation = ''
    this.targetLocation = ''
    this.sourceAddressString = ''
    this.targetAddressString = ''
    this.geocoder = null
    this.directionsFormElements = {
      source: {
        input: null,
        autocomplete: null
      },
      target: {
        input: null,
        autocomplete: null
      }
    }
    this.spinner = new Spinner();

    // Override the default marker icon with a fontawesome based icon
    const iconHeight = 36
    const iconWidth = 36
    L.Marker.prototype.options.icon = L.divIcon({
      html: `<span class="fa-layers fa-3x">
               <i class="fas fa-circle"
                  style="color: white; font-size: 12px; transform: translate(0, -4px)"></i>
               <i class="fas fa-map-marker-alt"
                  style="color: rgb(40, 132, 205);"></i>
             </span>`,
      iconSize: [iconWidth, iconHeight],
      iconAnchor: [iconWidth/2, iconHeight],
      popupAnchor: [0, -iconHeight],
      className: 'defaultMarker'
    });

    if (document.readyState === "loading") {
      // Start the app once the DOM is ready
      document.addEventListener('DOMContentLoaded', this.start.bind(this))
    } else {
      this.start()
    }

  }

  start() {
    // Create the leaflet map
    this.map = this.createMap()

    // Store references to DOM elements we'll need
    const $directionsForm = $('#input-elements')
    const sourceInput = document.getElementById('source')

    const targetInput = document.getElementById('target')

    // This uses the same keys as the `markers` object for convenience
    // in the code below
    this.directionsFormElements = {
      source: {
        input: sourceInput,
        autocomplete: null
      },
      target: {
        input: targetInput,
        autocomplete: null
      }
    }

    this.$routeEstimate = $('#route-estimate')

    // Setup interactive tooltip elements (via jQuery UI)
    $('[data-toggle="tooltip"]').tooltip()

    this.gpsLocationString = 'My position'

    this.isMobileScreen = $(window).outerWidth() <= 768

    // Make sure the map always fits the full height of the screen
    $(window).resize(() => {
      var windowHeight = $(window).innerHeight()
      var offsetTop = $('.navbar')[0].offsetHeight
      // Add controls to the top offset on mobile screens, where they merge
      // with the navbar
      if (this.isMobileScreen) { offsetTop += $('#controls-container')[0].offsetHeight }
      var mapHeight = windowHeight - offsetTop
      $('#map').css('height', mapHeight)
      // Invalidate the map size so that Leaflet will re-check the container's
      // dimensions and propagate them to all layers, including the Google
      // layer integration. This is important because otherwise those layers
      // may not pick up on window size changes, leading to areas of the map
      // appearing to fail to load
      this.map.invalidateSize()
    }).resize()

    // Recalculate map size when controls are toggled
    $directionsForm.on('shown.bs.collapse hidden.bs.collapse', function (e) {
      $(window).resize()
    })

    this.createLegend().addTo(this.map)

    // Allow users to name and save their own locations by double clicking on the map
    this.userLocationsCheckbox = document.getElementById('enable-user-locations')
    this.handleLocationsCheckboxChange = (event) => {
      this.preferences.userLocationsEnabled = event.target.checked
      saveUserPreferences(this.preferences)

      if (event.target.checked && !this.userLocations) {
        this.userLocations = new UserLocations(this)
      } else {
        this.userLocations.unmount()
        this.userLocations = null
      }
    }
    this.userLocationsCheckbox.addEventListener('change', this.handleLocationsCheckboxChange)

    this.preferences = getUserPreferences()
    if (this.preferences.userLocationsEnabled) {
      this.userLocationsCheckbox.checked = true
      this.userLocationsCheckbox.dispatchEvent(new Event('change'))
    }

    // Load the routes layer (first call hits backend, subsequent reloads reuse cache)
    this.loadCalmRoutes()

    // Define behavior for the search button
    $directionsForm.submit(this.search.bind(this))

    // Define behavior for the "Reset search" button
    $('#reset-search').click(this.reset.bind(this))

    const isHidden = (elem) => { return $(elem).data('state') === 'hidden' }

    const toggleControlText = (elem, showText, hideText) => {
      let innerHTML
      let state
      if (isHidden(elem)) {
        innerHTML = `&and; ${hideText}`
        state = 'shown'
      } else {
        innerHTML = `&or; ${showText}`
        state = 'hidden'
      }
      $(elem).html(innerHTML)
      $(elem).data('state', state)
    }

    this.$hideSearch = $('#hide')
    // Toggle text on Show/Hide button
    this.$hideSearch.click(function (e) {
      $(window).resize()
      toggleControlText(this, 'Search for a route', 'Hide search box')
    })

    // Show the search box by default on desktop
    if (!this.isMobileScreen) { this.$hideSearch.click() }

    // Watch the user's location and update the map as it changes
    this.geolocation = new Geolocation(this)

    // Set up google autocomplete for the source/target search inputs
    for (const [name, { input }] of Object.entries(this.directionsFormElements)) {
      this.directionsFormElements[name]['autocomplete'] = autocomplete.initAutocomplete(input, name, this)
    }

    // Add "My position" as an option to the autocomplete
    autocomplete.addCustomOption(this, this.gpsLocationString, (markerName) => {
      const latlng = this.geolocation.marker.getLatLng()
      this.setSourceOrTargetLocation(markerName, latlng.lat, latlng.lng, this.gpsLocationString)
    })

    this.applyInitialQueryParams(window.location.search)
  }

  async applyInitialQueryParams(searchString = '') {
    const urlParams = new URLSearchParams(searchString)
    const showBbox = urlParams.get('showBbox')
    const sourceAddressParam = urlParams.get('sourceAddress')
    const targetAddressParam = urlParams.get('targetAddress')
    const sourceCoordsParam = urlParams.get('sourceCoordinates')
    const targetCoordsParam = urlParams.get('targetCoordinates')
    const sourceCoordsFromUrl = this.parseCoordinateParam(sourceCoordsParam)
    const targetCoordsFromUrl = this.parseCoordinateParam(targetCoordsParam)
    const sourceAddress = sourceAddressParam || this.fromAddress
    const targetAddress = targetAddressParam || this.toAddress

    if (showBbox && showBbox === 'true') {
      this.showBbox = true
    }

    if (sourceAddressParam) {
      this.sourceAddressString = sourceAddressParam
      this.prefillAddressInput('source', sourceAddressParam)
    }
    if (targetAddressParam) {
      this.targetAddressString = targetAddressParam
      this.prefillAddressInput('target', targetAddressParam)
    }

    if (sourceCoordsFromUrl) {
      const sourceHasAddress = Boolean(sourceAddress)
      const sourceDisplay = sourceHasAddress ? sourceAddress : sourceCoordsParam
      this.setSourceLocation(sourceCoordsFromUrl.lat, sourceCoordsFromUrl.lng, sourceDisplay)
    }
    if (targetCoordsFromUrl) {
      const targetHasAddress = Boolean(targetAddress)
      const targetDisplay = targetHasAddress ? targetAddress : targetCoordsParam
      this.setTargetLocation(targetCoordsFromUrl.lat, targetCoordsFromUrl.lng, targetDisplay)
    }

    const submitIfReady = () => {
      if (this.sourceLocation && this.targetLocation) {
        this.submitSearchForm()
        return true
      }
      return false
    }

    const geocodeJobs = []
    const addJob = (kind, address, setter) => {
      geocodeJobs.push(
        this.geocodeAddress(address).then(({ lat, lng }) => setter(lat, lng)).catch((status) => {
          console.error(`Geocode failed for ${kind} address:`, status)
          alert(`Could not find the ${kind} address: ` + address)
          throw status
        })
      )
    }

    if (!sourceCoordsFromUrl && sourceAddress) {
      addJob('start', sourceAddress, (lat, lng) => this.setSourceLocation(lat, lng, sourceAddress))
    }
    if (!targetCoordsFromUrl && targetAddress) {
      addJob('destination', targetAddress, (lat, lng) => this.setTargetLocation(lat, lng, targetAddress))
    }

    if (geocodeJobs.length) {
      try {
        await Promise.all(geocodeJobs)
      } catch (err) {
        return false
      }
    }

    submitIfReady()
    return true
  }

  submitSearchForm() {
    $('#input-elements').submit()
  }

  geocodeAddress(address) {
    if (!this.geocoder) {
      this.geocoder = new google.maps.Geocoder()
    }
    return new Promise((resolve, reject) => {
      this.geocoder.geocode({ address }, (results, status) => {
        if (status === 'OK' && results[0]) {
          const location = results[0].geometry.location
          resolve({ lat: location.lat(), lng: location.lng() })
        } else {
          reject(status)
        }
      })
    })
  }

  // Fetch (once) and render the annotated routes layer, caching the data after the initial request
  loadCalmRoutes() {
    if (this.calmRoutesData) {
      this.renderCalmRoutesLayer(this.calmRoutesData)
      return
    }

    // Start spinner while we retrieve initial route map
    this.spin(true)
    $.getJSON(this.routeListUrl).done((data) => {
      this.calmRoutesData = data
      this.renderCalmRoutesLayer(data)
    }).fail(function (jqxhr, textStatus, error) {
      console.log(textStatus + ': ' + error)
    }).always(() => {
      this.spin(false)
    })
  }

  renderCalmRoutesLayer(data) {
    if (this.calmRoutesLayer) {
      this.map.removeLayer(this.calmRoutesLayer)
      this.calmRoutesLayer = null
    }
    const opacity = this.directionsRouteLayer ? 0.3 : 0.6

    this.calmRoutesLayer = L.geoJSON(data, {
      style: (feature) => {
        return { color: this.getLineColor(feature.properties.type), opacity }
      },
      interactive: false,
      filter: (feature) => {
        const routeType = this.routeTypes[feature.properties.type]
        return routeType ? routeType.visible === true : false
      }
    }).addTo(this.map)
  }

  // Create a legend
  createLegend() {
    const legend = L.control({ position: 'bottomright' })
    legend.onAdd = (map) => {
      let div = L.DomUtil.create('div', 'info legend hideable-legend')
      const closeButton = L.DomUtil.create('button', 'legend-close', div)
      closeButton.setAttribute('type', 'button')
      closeButton.setAttribute('aria-label', 'Hide legend')
      closeButton.textContent = '×'

      L.DomEvent.on(closeButton, 'click', (e) => {
        L.DomEvent.stopPropagation(e)
        L.DomEvent.preventDefault(e)
        div.style.display = 'none'
      })

      const routeEntries = Object.entries(this.routeTypes)
      for (const [type, { color, description, visible, legend }] of routeEntries) {
        // Skip anything that isn't configured for the legend
        if (!legend) { continue }
        const lineColor = color || '#7ea4e1'
        
        // Create a container for each legend item
        const item = L.DomUtil.create('div', 'legend-item', div)
        item.setAttribute('data-route-type', type)
        if (!visible) {
          item.classList.add('legend-item-inactive')
        }
        
        // Create the color box
        const colorBox = L.DomUtil.create('i', '', item)
        colorBox.style.background = lineColor
        
        // Create the text label
        const label = L.DomUtil.create('span', '', item)
        label.textContent = description
        
        // Add click handler to container to toggle the visibility of the route type
        L.DomEvent.on(item, 'click', (e) => {
          L.DomEvent.stopPropagation(e)
          this.toggleCalmRouteTypeVisibility(type)
        })
      }
      
      // Prevent map interactions when clicking on legend
      L.DomEvent.disableClickPropagation(div)
      
      return div
    }
    return legend
  }

  getLineColor(type) {
    const routeType = this.routeTypes[type]
    return routeType ? routeType.color : '#7ea4e1'
  }

  // Toggle the visibility of a route type
  toggleCalmRouteTypeVisibility(type) {
    const routeType = this.routeTypes[type]
    if (!routeType) { return }
    routeType.visible = !routeType.visible
    
    // Update the legend item appearance
    const legendItem = document.querySelector(`.legend-item[data-route-type="${type}"]`)
    if (legendItem) {
      if (routeType.visible) {
        legendItem.classList.remove('legend-item-inactive')
      } else {
        legendItem.classList.add('legend-item-inactive')
      }
    }
    
    // Reload the routes layer with the new filter
    this.reloadCalmRoutes()
  }

  // Reload all routes with current filters
  reloadCalmRoutes() {
    if (this.calmRoutesLayer) {
      this.map.removeLayer(this.calmRoutesLayer)
      this.calmRoutesLayer = null
    }
    this.loadCalmRoutes()
  }

  parseCoordinateParam(value) {
    if (!value) { return null }
    const parts = value.split(',')
    if (parts.length !== 2) { return null }
    const lat = parseFloat(parts[0])
    const lng = parseFloat(parts[1])
    if (Number.isNaN(lat) || Number.isNaN(lng)) { return null }
    return { lat, lng }
  }

  prefillAddressInput(name, value) {
    const element = this.directionsFormElements[name]
    if (element && element.input) {
      element.input.value = value
    }
  }

  // Try to parse the value of the input field as a coordinate string and set the location if successful
  applyCoordinatesInput(markerName) {
    const element = this.directionsFormElements && this.directionsFormElements[markerName]
    if (!element || !element.input) { return }
    const rawValue = (element.input.value || '').trim()
    if (!rawValue) { return }
    const coords = this.parseCoordinateParam(rawValue)
    if (!coords) { return }
    this.setSourceOrTargetLocation(markerName, coords.lat, coords.lng, rawValue)
  }

  escapeHtml(value = '') {
    const htmlEscapes = {
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;'
    }
    return value.replace(/[&<>"']/g, (char) => htmlEscapes[char])
  }

  updateUrlWithParams(params) {
    const basePath = '/'
    const query = params.toString()
    const newUrl = query ? `${basePath}?${query}` : basePath
    window.history.pushState({}, '', newUrl)
  }

  inputUsesCoordinates(markerName) {
    const element = this.directionsFormElements && this.directionsFormElements[markerName]
    if (!element || !element.input) { return false }
    const rawValue = (element.input.value || '').trim()
    if (!rawValue) { return false }
    return Boolean(this.parseCoordinateParam(rawValue))
  }

  clearRouteQueryParams() {
    const params = new URLSearchParams(window.location.search)
    params.delete('sourceAddress')
    params.delete('targetAddress')
    params.delete('sourceCoordinates')
    params.delete('targetCoordinates')
    this.updateUrlWithParams(params)
  }

  setRouteQueryParams(fromAddr, toAddr, sourceCoords, targetCoords) {
    const params = new URLSearchParams(window.location.search)
    if (fromAddr) {
      params.set('sourceAddress', fromAddr)
    } else {
      params.delete('sourceAddress')
    }
    if (toAddr) {
      params.set('targetAddress', toAddr)
    } else {
      params.delete('targetAddress')
    }
    if (sourceCoords) {
      params.set('sourceCoordinates', sourceCoords)
    } else {
      params.delete('sourceCoordinates')
    }
    if (targetCoords) {
      params.set('targetCoordinates', targetCoords)
    } else {
      params.delete('targetCoordinates')
    }
    this.updateUrlWithParams(params)
  }

  // Clear only the search result, keeping both endpoint markers and inputs.
  clearDirections() {
    const pendingRequest = this.directionsRequest
    if (pendingRequest) {
      // Forget the request before aborting it: abort() runs its fail and
      // always callbacks synchronously, and they must see it as superseded so
      // they don't show an error alert or stop the spinner a second time
      this.directionsRequest = null
      pendingRequest.abort()
      // Only stop the spinner if a route search started it. The spinner is
      // shared with loadCalmRoutes()
      this.spin(false)
    }
    if (this.directionsRouteLayer) {
      this.map.removeLayer(this.directionsRouteLayer)
      // Null this out rather than just removing the layer, since
      // renderCalmRoutesLayer() checks it to decide the network's opacity
      this.directionsRouteLayer = null
    }
    this.calmRoutesLayer?.setStyle({ opacity: 0.6 })
    this.hideRouteEstimate()
    // Drop both endpoints from the URL, not just the one that changed, so that
    // the URL only describes a route when one is displayed
    this.clearRouteQueryParams()
  }

  // Inputs are automatically reset because the button that triggers this has `type="reset"`
  reset() {
    this.clearDirections()
    if (this.markers['source']) { this.map.removeLayer(this.markers['source']) }
    if (this.markers['target']) { this.map.removeLayer(this.markers['target']) }
    this.sourceAddressString = ''
    this.targetAddressString = ''
  }

  // Start or stop the spinner
  spin(shouldSpin) {
    if (!this.mapContainer) {
      return
    }

    if (!this.spinner) {
      this.spinner = new Spinner()
    }

    shouldSpin ? this.spinner.spin(this.mapContainer) : this.spinner.stop()
  }

  // Set up the base leaflet map and styles
  createMap() {

    this.mapContainer = document.getElementById('map')
    const map = L.map(this.mapContainer)

    const googleStyles = [
      {
        stylers: [
          { saturation: -100 },
          { lightness: 40 }
        ]
      },
      {
        featureType: 'poi',
        elementType: 'labels',
        stylers: [{ visibility: 'off' }]
      },
      {
        featureType: 'transit',
        elementType: 'labels',
        stylers: [{ visibility: 'off' }]
      },
      {
        featureType: 'administrative.neighborhood',
        elementType: 'labels',
        stylers: [{ visibility: 'off' }]
      },
      {
        featureType: 'road.highway',
        elementType: 'labels',
        stylers: [{ visibility: 'off' }]
      },
    ]

    // Load basemap
    const streets = L.gridLayer.googleMutant({type: 'roadmap', styles: googleStyles })
    map.addLayer(streets).setView([41.87, -87.62], 11)

    map.attributionControl.setPrefix('')
    map.attributionControl.addAttribution(
      '<a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a>'
    )

    return map
  }

  // Search for a chill route between the two locations selected in the
  // form, then display it on the map
  search(e) {
    e.preventDefault()
    this.applyCoordinatesInput('source')
    this.applyCoordinatesInput('target')
    const source = this.sourceLocation
    const target = this.targetLocation
    if (source === '') {
      alert('Source is required for search')
    } else if (target == '') {
      alert('Target is required for search')
    } else {
      const fromAddr = this.inputUsesCoordinates('source') ? null : this.sourceAddressString
      const toAddr = this.inputUsesCoordinates('target') ? null : this.targetAddressString
      const sourceCoords = this.sourceLocation
      const targetCoords = this.targetLocation

      this.setRouteQueryParams(fromAddr, toAddr, sourceCoords, targetCoords)
      if (this.isMobileScreen && this.$hideSearch.data('state') === 'shown') {
        this.$hideSearch.click()
      }

      this.spin(true)
      // Each callback below returns early if its request has been superseded
      // by a newer search, an endpoint change, or a reset. Without this, a
      // slow response could draw an outdated route over a newer one, or stop
      // the spinner while the newer search is still loading
      const request = $.getJSON(this.routeUrl + '?' + $.param({ source, target, showBbox: this.showBbox }))
      const previousRequest = this.directionsRequest
      // Replace the current request before aborting the previous one, since
      // abort() runs the previous request's callbacks synchronously
      this.directionsRequest = request
      previousRequest?.abort()
      request.done((data) => {
        if (this.directionsRequest !== request) { return }
        if (this.directionsRouteLayer) {
          this.map.removeLayer(this.directionsRouteLayer)
        }
        this.directionsRouteLayer = L.geoJSON(data.route, {
          style: (feature) => {
            return { weight: 5, color: this.getLineColor(feature.properties.type) }
          },
          onEachFeature: function (feature, layer) {
            layer.bindPopup(
              `<strong>Name:</strong> ${feature.properties.name}<br>` +
              `<strong>Type:</strong> ${feature.properties.type ? feature.properties.type : 'non-mellow street'}`
            )
          }
        }).addTo(this.map)
        // Lower opacity on non-route street colors
        this.calmRoutesLayer?.setStyle({ opacity: 0.3 })
        this.map.fitBounds(this.directionsRouteLayer.getBounds())
        this.showRouteEstimate(
          data.route.properties.distance,
          data.route.properties.time,
          data.route.properties.major_streets
        )
      }).fail((jqxhr, textStatus, error) => {
        if (this.directionsRequest !== request) { return }
        const err = textStatus + ': ' + error
        alert('Request failed: ' + err)
      }).always(() => {
        if (this.directionsRequest !== request) { return }
        this.directionsRequest = null
        this.spin(false)
      })
    }
  }

  // Create a marker or move an existing one to a new location. If addressString
  // is supplied, and markerName is "source" or "target", also update the associated
  // <input> to show addressString.
  setMarkerLocation(markerName, lat, lng, addressString = '') {
    // Create the marker if it doesn't exist
    if (!this.markers[markerName]) {
      this.addMarker(markerName, L.marker([lat, lng]))
    } else {
      // Move it to the new location if it does
      this.markers[markerName].setLatLng({
        lat: lat,
        lng: lng
      })
    }

    if (this.directionsFormElements[markerName]) {
      const { input } = this.directionsFormElements[markerName]

      if (addressString) {
        const escapedAddress = this.escapeHtml(addressString)
        // Update the marker's popup with escaped HTML
        this.markers[markerName].unbindPopup().bindPopup(escapedAddress)
        // Update the user-facing text input field
        input.value = addressString
      }

      this.map.setView([lat, lng])

      return this.markers[markerName]
    }
  }

  zoomToLocation(lat, lng) {
    this.map.setView([lat, lng], 14)
  }

  serializeLocation(lat, lng) {
    return `${lat},${lng}`
  }

  setSourceOrTargetLocation(markerName, lat, lng, addressString) {
    if (markerName === "source") {
      this.setSourceLocation(lat, lng, addressString)
    } else if (markerName === "target") {
      this.setTargetLocation(lat, lng, addressString)
    }
  }

  setSourceLocation(lat, lng, addressString) {
    const location = this.serializeLocation(lat, lng)
    // Clear the old route only if the endpoint actually moves, because
    // search() re-applies typed coordinates through this method on every
    // search. Also skip clearing when there's no route or request, because
    // clearing removes the route params from the URL, and on page load
    // applyInitialQueryParams() sets endpoints from those same params
    if (location !== this.sourceLocation && (this.directionsRouteLayer || this.directionsRequest)) {
      this.clearDirections()
    }
    this.sourceLocation = location
    this.sourceAddressString = addressString
    this.setMarkerLocation('source', lat, lng, addressString)
  }

  setTargetLocation(lat, lng, addressString) {
    const location = this.serializeLocation(lat, lng)
    // See setSourceLocation() for why clearing is conditional
    if (location !== this.targetLocation && (this.directionsRouteLayer || this.directionsRequest)) {
      this.clearDirections()
    }
    this.targetLocation = location
    this.targetAddressString = addressString
    this.setMarkerLocation('target', lat, lng, addressString)
  }

  // Remove a marker from the map and our list of markers
  removeMarker(name) {
    this.map.removeLayer(this.markers[name])
    delete this.markers[name]
  }

  // Add a marker to the map and our list of markers
  addMarker(name, marker) {
    marker.addTo(this.map)
    this.markers[name] = marker
  }

  showRouteEstimate(distance, time, majorStreets = []) {
    const viaText = this.formatViaText(majorStreets)
    const summary = viaText ? `<strong>${time}</strong> (${distance}) ${viaText}` : `<strong>${time}</strong> (${distance})`
    this.$routeEstimate.html(summary)
    this.$routeEstimate.show()
    this.$hideSearch.addClass('mt-1')
  }

  formatViaText(streets = []) {
    const names = streets.slice(0, 3).filter(name => !!name)
    if (names.length === 0) {
      return ''
    }
    if (names.length === 1) {
      return `via ${names[0]}`
    }
    if (names.length === 2) {
      return `via ${names[0]} and ${names[1]}`
    }
    const leading = names.slice(0, -1).join(', ')
    const last = names[names.length - 1]
    return `via ${leading}, and ${last}`
  }

  hideRouteEstimate() {
    this.$routeEstimate.hide()
    this.$routeEstimate.html('')
    this.$hideSearch.removeClass('mt-1')
  }
}
