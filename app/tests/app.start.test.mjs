import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

// The browser bundle imports styles and Leaflet, which requires a real DOM.
// Node can't import app.js directly, so bundle it in memory with the CSS
// stubbed out and both Leaflet packages swapped for a minimal mock, then import
// the bundle from a data: URL.
const { outputFiles } = await build({
  entryPoints: [fileURLToPath(new URL('../mbm/static/js/app.js', import.meta.url))],
  bundle: true,
  write: false,
  format: 'esm',
  loader: { '.css': 'empty' },
  plugins: [{
    name: 'mock-leaflet',
    setup(build) {
      build.onResolve({ filter: /^leaflet(\.gridlayer\.googlemutant)?$/ }, () => ({
        path: fileURLToPath(new URL('./leaflet.mock.mjs', import.meta.url))
      }))
    }
  }]
})
const { default: App } = await import('data:text/javascript,' + encodeURIComponent(outputFiles[0].text))

global.document = {
  // Make the App constructor defer start() to DOMContentLoaded (which never
  // fires here) so it doesn't try to build the real map and form
  readyState: 'loading',
  addEventListener: () => {}
}

const noop = () => {}

const createApp = ({ fromAddress = '', toAddress = '' } = {}) => {
  const app = new App('/routes', '/route', fromAddress, toAddress)
  let submitCount = 0

  app.submitSearchForm = () => { submitCount += 1 }
  app.setSourceLocation = (lat, lng, address) => {
    app.sourceLocation = `${lat},${lng}`
    app.sourceAddressString = address
  }
  app.setTargetLocation = (lat, lng, address) => {
    app.targetLocation = `${lat},${lng}`
    app.targetAddressString = address
  }

  return {
    app,
    getSubmitCount: () => submitCount
  }
}

const mockAjax = () => {
  const chain = {
    done: noop,
    fail: noop,
    always: noop
  }
  chain.done = function () { return this }
  chain.fail = function () { return this }
  chain.always = function (cb) { if (cb) { cb() } return this }
  return chain
}

test.beforeEach(() => {
  global.alert = () => {}
  global.window = {
    location: { search: '' },
    history: { pushState: noop }
  }
  const dollar = (selector) => {
    if (selector === '#input-elements') {
      return { submit: noop }
    }
    return {
      is: () => false
    }
  }
  dollar.getJSON = () => mockAjax()
  dollar.param = (obj) => new URLSearchParams(obj).toString()
  global.$ = dollar
})

test('applies provided coordinates and submits immediately', async () => {
  const { app, getSubmitCount } = createApp({ fromAddress: 'Start', toAddress: 'End' })

  await app.applyInitialQueryParams('?sourceCoordinates=1,2&targetCoordinates=3,4')

  assert.equal(app.sourceLocation, '1,2')
  assert.equal(app.targetLocation, '3,4')
  assert.equal(app.sourceAddressString, 'Start')
  assert.equal(app.targetAddressString, 'End')
  assert.equal(getSubmitCount(), 1)
})

test('geocodes a missing destination before submitting', async () => {
  const { app, getSubmitCount } = createApp({ fromAddress: 'Start', toAddress: 'End' })
  const geocodeCalls = []
  app.geocodeAddress = (address) => {
    geocodeCalls.push(address)
    if (address === 'End') {
      return Promise.resolve({ lat: 41.9, lng: -87.7 })
    }
    return Promise.resolve({ lat: 41.8, lng: -87.6 })
  }

  await app.applyInitialQueryParams('?sourceCoordinates=1,2')

  assert.deepEqual(geocodeCalls, ['End'])
  assert.equal(app.targetLocation, '41.9,-87.7')
  assert.equal(getSubmitCount(), 1)
})

test('prefills just the source address and not the target address without auto-submitting', async () => {
  const { app, getSubmitCount } = createApp()
  const geocodeCalls = []
  let alertCount = 0
  global.alert = () => { alertCount += 1 }
  app.geocodeAddress = (address) => {
    geocodeCalls.push(address)
    return Promise.resolve({ lat: 10, lng: 20 })
  }

  await app.applyInitialQueryParams('?sourceAddress=Solo Start')

  assert.deepEqual(geocodeCalls, ['Solo Start'])
  assert.equal(app.sourceLocation, '10,20')
  assert.equal(app.sourceAddressString, 'Solo Start')
  assert.equal(getSubmitCount(), 0)
  assert.equal(alertCount, 0)
})

test('shows coordinate strings when no address is provided', async () => {
  const { app, getSubmitCount } = createApp()

  await app.applyInitialQueryParams('?sourceCoordinates=1.25,2.5&targetCoordinates=3.75,4.5')

  assert.equal(app.sourceAddressString, '1.25,2.5')
  assert.equal(app.targetAddressString, '3.75,4.5')
  assert.equal(app.sourceLocation, '1.25,2.5')
  assert.equal(app.targetLocation, '3.75,4.5')
  assert.equal(getSubmitCount(), 1)
})

test('does not geocode when coordinates provided in query params', async () => {
  const { app } = createApp()
  let geocodeCount = 0
  app.geocodeAddress = () => {
    geocodeCount += 1
    return Promise.resolve({ lat: 1, lng: 2 })
  }

  await app.applyInitialQueryParams('?sourceCoordinates=41.9,-87.6&targetCoordinates=42.0,-87.7')

  assert.equal(geocodeCount, 0)
  assert.equal(app.sourceLocation, '41.9,-87.6')
  assert.equal(app.targetLocation, '42,-87.7')
})

test('skips submission when geocoding fails', async () => {
  const { app, getSubmitCount } = createApp({ fromAddress: 'Start', toAddress: 'End' })
  const alerts = []
  global.alert = (message) => { alerts.push(message) }
  const consoleErrors = []
  const originalConsoleError = console.error
  console.error = (...args) => { consoleErrors.push(args) }
  app.geocodeAddress = (address) => {
    if (address === 'End') {
      return Promise.reject('ZERO_RESULTS')
    }
    return Promise.resolve({ lat: 1, lng: 2 })
  }

  const result = await app.applyInitialQueryParams('')

  console.error = originalConsoleError // Restore original console.error
  assert.equal(result, false)
  assert.equal(getSubmitCount(), 0)
  assert.ok(alerts.some((msg) => msg.includes('destination')))
  assert.equal(consoleErrors.length, 1)
  assert.equal(consoleErrors[0][0], 'Geocode failed for destination address:')
  assert.equal(consoleErrors[0][1], 'ZERO_RESULTS')
})

test('does not auto-submit when query params are empty', async () => {
  const { app, getSubmitCount } = createApp()

  await app.applyInitialQueryParams('')

  assert.equal(getSubmitCount(), 0)
})

test('search populates query params after manual submission', async () => {
  const historyCalls = []
  global.window.history.pushState = (_state, _title, url) => {
    historyCalls.push(url)
    const queryIndex = url.indexOf('?')
    global.window.location.search = queryIndex >= 0 ? url.slice(queryIndex) : ''
  }

  const { app } = createApp()
  app.map = {
    spin: noop,
    removeLayer: noop,
    fitBounds: noop
  }
  app.allRoutesLayer = { setStyle: noop }
  app.showRouteEstimate = noop
  app.sourceLocation = '1,2'
  app.targetLocation = '3,4'
  app.sourceAddressString = 'Start Address'
  app.targetAddressString = 'End Address'

  app.search({ preventDefault: noop })

  assert.ok(historyCalls.length > 0, 'history.pushState should be called')
  const lastUrl = historyCalls.at(-1)
  const params = new URLSearchParams(lastUrl.split('?')[1] || '')
  assert.equal(params.get('sourceAddress'), 'Start Address')
  assert.equal(params.get('targetAddress'), 'End Address')
  assert.equal(params.get('sourceCoordinates'), '1,2')
  assert.equal(params.get('targetCoordinates'), '3,4')
})

test('manual search preserves unrelated query parameters', async () => {
  const historyCalls = []
  global.window.location.search = '?utm_source=duckduckgo.com'
  global.window.history.pushState = (_state, _title, url) => {
    historyCalls.push(url)
    const queryIndex = url.indexOf('?')
    global.window.location.search = queryIndex >= 0 ? url.slice(queryIndex) : ''
  }

  const { app } = createApp()
  app.map = {
    spin: noop,
    removeLayer: noop,
    fitBounds: noop
  }
  app.allRoutesLayer = { setStyle: noop }
  app.showRouteEstimate = noop
  app.sourceLocation = '10,20'
  app.targetLocation = '30,40'
  app.sourceAddressString = 'Start'
  app.targetAddressString = 'End'

  app.search({ preventDefault: noop })

  const lastUrl = historyCalls.at(-1)
  const params = new URLSearchParams(lastUrl.split('?')[1] || '')
  assert.equal(params.get('sourceAddress'), 'Start')
  assert.equal(params.get('targetAddress'), 'End')
  assert.equal(params.get('sourceCoordinates'), '10,20')
  assert.equal(params.get('targetCoordinates'), '30,40')
  assert.equal(params.get('utm_source'), 'duckduckgo.com')
})

test('manual search accepts coordinate input strings', () => {
  const { app } = createApp()
  const getJSONUrls = []
  const originalGetJSON = $.getJSON
  $.getJSON = (url) => {
    getJSONUrls.push(url)
    return mockAjax()
  }
  const historyCalls = []
  global.window.history.pushState = (_state, _title, url) => {
    historyCalls.push(url)
    const queryIndex = url.indexOf('?')
    global.window.location.search = queryIndex >= 0 ? url.slice(queryIndex) : ''
  }

  app.map = {
    spin: noop,
    removeLayer: noop,
    fitBounds: noop
  }
  app.allRoutesLayer = { setStyle: noop }
  app.showRouteEstimate = noop
  app.directionsFormElements.source.input = { value: '41.8,-87.6' }
  app.directionsFormElements.target.input = { value: '41.9,-87.7' }

  app.sourceLocation = ''
  app.targetLocation = ''

  app.search({ preventDefault: noop })

  $.getJSON = originalGetJSON

  assert.equal(app.sourceLocation, '41.8,-87.6')
  assert.equal(app.targetLocation, '41.9,-87.7')
  assert.equal(getJSONUrls.length, 1)
  const params = new URLSearchParams(getJSONUrls[0].split('?')[1])
  assert.equal(params.get('source'), '41.8,-87.6')
  assert.equal(params.get('target'), '41.9,-87.7')
  const lastUrl = historyCalls.at(-1)
  const locationParams = new URLSearchParams(lastUrl.split('?')[1] || '')
  assert.equal(locationParams.get('sourceAddress'), null)
  assert.equal(locationParams.get('targetAddress'), null)
  assert.equal(locationParams.get('sourceCoordinates'), '41.8,-87.6')
  assert.equal(locationParams.get('targetCoordinates'), '41.9,-87.7')
})

test('manual coordinate search removes existing address params', () => {
  const historyCalls = []
  global.window.location.search = '?sourceAddress=OldStart&targetAddress=OldEnd&utm_source=duckduckgo.com'
  global.window.history.pushState = (_state, _title, url) => {
    historyCalls.push(url)
    const queryIndex = url.indexOf('?')
    global.window.location.search = queryIndex >= 0 ? url.slice(queryIndex) : ''
  }

  const { app } = createApp()
  app.map = {
    spin: noop,
    removeLayer: noop,
    fitBounds: noop
  }
  app.allRoutesLayer = { setStyle: noop }
  app.showRouteEstimate = noop
  app.directionsFormElements.source.input = { value: '42.0,-87.7' }
  app.directionsFormElements.target.input = { value: '42.1,-87.8' }
  app.sourceLocation = ''
  app.targetLocation = ''

  app.search({ preventDefault: noop })

  const lastUrl = historyCalls.at(-1)
  const params = new URLSearchParams(lastUrl.split('?')[1] || '')
  assert.equal(params.get('sourceAddress'), null)
  assert.equal(params.get('targetAddress'), null)
  assert.equal(params.get('sourceCoordinates'), '42,-87.7')
  assert.equal(params.get('targetCoordinates'), '42.1,-87.8')
  assert.equal(params.get('utm_source'), 'duckduckgo.com')
})

const createRouteSearch = () => {
  const app = new App('/routes', '/route')
  const layers = new Set()
  const requests = []
  const state = { alerts: [] }
  global.alert = message => state.alerts.push(message)
  window.location.search = '?utm_source=map'
  window.history.pushState = (_state, _title, url) => {
    window.location.search = new URL(url, 'https://example.org').search
  }
  $.getJSON = () => {
    const request = {
      done(cb) { this.resolve = cb; return this },
      fail(cb) { this.reject = cb; return this },
      always(cb) { this.finish = cb; return this },
      // Like jqXHR, aborting runs the fail and always callbacks synchronously
      abort() {
        this.aborted = true
        this.reject?.(this, 'abort', 'abort')
        this.finish?.()
      }
    }
    requests.push(request)
    return request
  }
  app.map = {
    addLayer: layer => layers.add(layer),
    removeLayer: layer => layers.delete(layer),
    fitBounds: noop
  }
  app.calmRoutesLayer = { setStyle: ({ opacity }) => { state.opacity = opacity } }
  app.spin = spinning => { state.spinning = spinning }
  app.showRouteEstimate = distance => { state.distance = distance }
  app.hideRouteEstimate = () => { state.distance = null }
  app.setMarkerLocation = noop
  app.setSourceLocation(1, 2, 'Start')
  app.setTargetLocation(3, 4, 'End')
  app.search({ preventDefault: noop })
  return { app, requests, layers, state }
}

for (const endpoint of ['source', 'target']) {
  test(`selecting a different ${endpoint} removes the old route until the next search`, () => {
    const { app, requests, layers, state } = createRouteSearch()
    requests[0].resolve({ route: { properties: { distance: '2 mi' } } })
    requests[0].finish()
    assert.ok(layers.has(app.directionsRouteLayer))
    assert.equal(state.opacity, 0.3)
    assert.equal(state.distance, '2 mi')

    app.setSourceOrTargetLocation(endpoint, 5, 6, 'New address')

    assert.equal(layers.size, 0)
    assert.equal(app.directionsRouteLayer, null)
    assert.equal(state.opacity, 0.6)
    assert.equal(state.distance, null)
    assert.equal(window.location.search, '?utm_source=map')
    assert.equal(app.sourceLocation, endpoint === 'source' ? '5,6' : '1,2')
    assert.equal(app.targetLocation, endpoint === 'target' ? '5,6' : '3,4')
    assert.equal(requests.length, 1)
  })
}

test('a superseded route cannot redraw or stop a new search', () => {
  const { app, requests, layers, state } = createRouteSearch()
  app.setSourceOrTargetLocation('target', 5, 6, 'New address')
  assert.equal(state.spinning, false)
  assert.equal(requests[0].aborted, true)
  assert.deepEqual(state.alerts, [])
  app.search({ preventDefault: noop })
  requests[0].resolve({ route: { properties: { distance: '2 mi' } } })
  requests[0].finish()
  assert.equal(layers.size, 0)
  assert.equal(state.spinning, true)

  requests[1].resolve({ route: { properties: { distance: '3 mi' } } })
  requests[1].finish()
  app.setSourceOrTargetLocation('target', 5, 6, 'Same coordinates')
  assert.equal(layers.size, 1)
  assert.equal(state.distance, '3 mi')
  assert.equal(state.spinning, false)
})

test('reset ignores a late error from a pending search', () => {
  const { app, requests, state } = createRouteSearch()
  app.reset()
  assert.equal(requests[0].aborted, true)
  requests[0].reject(null, 'error', 'unavailable')
  requests[0].finish()
  assert.deepEqual(state.alerts, [])
  assert.equal(state.spinning, false)
})

test('searching again aborts a pending search without stopping the spinner', () => {
  const { app, requests, state } = createRouteSearch()
  app.search({ preventDefault: noop })
  assert.equal(requests[0].aborted, true)
  assert.deepEqual(state.alerts, [])
  assert.equal(state.spinning, true)

  requests[1].resolve({ route: { properties: { distance: '3 mi' } } })
  requests[1].finish()
  assert.equal(state.distance, '3 mi')
  assert.equal(state.spinning, false)
})
