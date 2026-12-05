// Create a Leaflet map with no user interaction
const map = L.map('map', {
    zoomControl: false,
    dragging: false,
    touchZoom: false,
    scrollWheelZoom: false,
    doubleClickZoom: false,
    boxZoom: false,
    keyboard: false
}).setView([40.394622345395554, 49.84926027776045], 13);

// Add OpenFreeMap's Dark vector style through MapLibre's Leaflet-compatible layer
MaplibreGLLeaflet.maplibreGL({
    style: 'https://tiles.openfreemap.org/styles/dark',
    attributionControl: false
}).addTo(map);
// Credit OpenFreeMap, OpenMapTiles, and the OpenStreetMap contributors
map.attributionControl.addAttribution(
    '<a href="https://openfreemap.org/" target="_blank">OpenFreeMap</a> &copy; <a href="https://openmaptiles.org/" target="_blank">OpenMapTiles</a> Data from <a href="https://www.openstreetmap.org/copyright" target="_blank">OpenStreetMap</a>'
);
// Remove the default Leaflet attribution prefix
map.attributionControl.setPrefix(false);

// Define the base geographical area for weather sampling across the Absheron peninsula and Caspian coast
const weatherBounds = L.latLngBounds([40.30, 49.70], [40.52, 50.20]);
// Calculate padding in pixels based on the map container's dimensions
const mapPadding = L.point(map.getSize().x / 2, map.getSize().y * 0.85);
const zoom = map.getZoom();
// Convert weatherBounds coordinates to projected map pixels at the current zoom level
const projectedNorthWest = map.project(weatherBounds.getNorthWest(), zoom);
const projectedSouthEast = map.project(weatherBounds.getSouthEast(), zoom);
const mapDisplayBounds = L.latLngBounds(
    // Expand both projected corners by the pixel padding and convert them back to geographical coordinates
    map.unproject(projectedNorthWest.subtract(mapPadding), zoom),
    map.unproject(projectedSouthEast.add(mapPadding), zoom)
);
// Set the expanded display bounds as the map's geographical movement limits
map.setMaxBounds(mapDisplayBounds);