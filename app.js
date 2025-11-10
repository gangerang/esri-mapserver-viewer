class ESRIMapServerViewer {
    constructor() {
        this.map = null;
        this.currentServiceUrl = null;
        this.currentLayer = null;
        this.layerMetadata = null;
        this.isDragging = false;
        this.clickStartPos = null;

        this.init();
    }

    init() {
        // Initialize Leaflet map
        this.map = L.map('map', {
            center: [-33.8688, 151.2093], // Sydney
            zoom: 10
        });

        // Add OpenStreetMap base layer
        L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
            attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
        }).addTo(this.map);

        // Setup event listeners
        this.setupEventListeners();
    }

    setupEventListeners() {
        const loadBtn = document.getElementById('load-btn');
        const serviceInput = document.getElementById('service-input');

        loadBtn.addEventListener('click', () => this.loadService());
        serviceInput.addEventListener('keypress', (e) => {
            if (e.key === 'Enter') this.loadService();
        });

        // Track mouse down/move to detect drag vs click
        this.map.on('mousedown', (e) => {
            this.isDragging = false;
            this.clickStartPos = e.containerPoint;
        });

        this.map.on('mousemove', (e) => {
            if (this.clickStartPos) {
                const dx = Math.abs(e.containerPoint.x - this.clickStartPos.x);
                const dy = Math.abs(e.containerPoint.y - this.clickStartPos.y);
                // If moved more than 5 pixels, consider it a drag
                if (dx > 5 || dy > 5) {
                    this.isDragging = true;
                }
            }
        });

        this.map.on('mouseup', (e) => {
            this.clickStartPos = null;
        });

        this.map.on('click', (e) => {
            if (!this.isDragging && this.currentServiceUrl) {
                this.queryAtPoint(e.latlng);
            }
        });
    }

    async loadService() {
        const serviceInput = document.getElementById('service-input');
        const loadBtn = document.getElementById('load-btn');
        const status = document.getElementById('status');
        const results = document.getElementById('results');
        const layerInfo = document.getElementById('layer-info');

        const serviceUrl = serviceInput.value.trim();
        if (!serviceUrl) {
            this.showError('Please enter a MapServer layer URL');
            return;
        }

        loadBtn.disabled = true;
        status.textContent = 'Loading service...';
        results.innerHTML = '<div class="loading"><div class="spinner"></div>Loading layer metadata...</div>';

        try {
            // Fetch layer metadata
            const metadataUrl = `${serviceUrl}?f=json`;
            const response = await fetch(metadataUrl);

            if (!response.ok) {
                throw new Error(`HTTP error! status: ${response.status}`);
            }

            const metadata = await response.json();

            if (metadata.error) {
                throw new Error(metadata.error.message || 'Failed to load layer');
            }

            this.layerMetadata = metadata;
            this.currentServiceUrl = serviceUrl;

            // Store the layer's spatial reference
            this.layerSR = metadata.extent?.spatialReference?.wkid ||
                          metadata.extent?.spatialReference?.latestWkid ||
                          4326;

            console.log('Layer spatial reference:', this.layerSR);

            // Check if query is supported
            const supportsQuery = metadata.capabilities?.includes('Query');
            if (!supportsQuery) {
                this.showError('This layer does not support querying');
                return;
            }

            // Display layer info
            layerInfo.textContent = `Layer: ${metadata.name || 'Unknown'} (SR: ${this.layerSR})`;

            // Remove existing layer if present
            if (this.currentLayer) {
                this.map.removeLayer(this.currentLayer);
            }

            // Add the layer using esri-leaflet
            this.addLayerToMap(serviceUrl, metadata);

            // Zoom to layer extent if available
            if (metadata.extent) {
                const extent = metadata.extent;
                const sr = extent.spatialReference?.wkid || extent.spatialReference?.latestWkid;

                // Check if extent is in Web Mercator (3857/102100) and needs conversion
                if (sr === 3857 || sr === 102100) {
                    // Convert Web Mercator to WGS84 for Leaflet bounds
                    const swLng = (extent.xmin / 20037508.34) * 180;
                    const swLat = (Math.atan(Math.exp(extent.ymin / 20037508.34 * Math.PI)) * 360 / Math.PI) - 90;
                    const neLng = (extent.xmax / 20037508.34) * 180;
                    const neLat = (Math.atan(Math.exp(extent.ymax / 20037508.34 * Math.PI)) * 360 / Math.PI) - 90;

                    const bounds = L.latLngBounds([swLat, swLng], [neLat, neLng]);
                    this.map.fitBounds(bounds, { padding: [50, 50] });
                } else {
                    // Assume coordinates are already in geographic (lat/lng)
                    const bounds = L.latLngBounds(
                        [extent.ymin, extent.xmin],
                        [extent.ymax, extent.xmax]
                    );
                    this.map.fitBounds(bounds, { padding: [50, 50] });
                }
            }

            status.textContent = 'Click on the map to query features';
            results.innerHTML = '<div class="info-message">Click on the map to query features at that location.</div>';

        } catch (error) {
            console.error('Error loading service:', error);
            this.showError(`Failed to load service: ${error.message}`);
        } finally {
            loadBtn.disabled = false;
        }
    }

    addLayerToMap(serviceUrl, metadata) {
        // Extract base URL and layer ID
        const match = serviceUrl.match(/(.*\/MapServer)\/(\d+)/);
        if (!match) {
            throw new Error('Invalid MapServer URL format');
        }

        const baseUrl = match[1];
        const layerId = parseInt(match[2]);

        // Use esri-leaflet to add the dynamic map layer
        this.currentLayer = L.esri.dynamicMapLayer({
            url: baseUrl,
            layers: [layerId],
            opacity: 0.8,
            f: 'image'
        });

        this.currentLayer.addTo(this.map);

        console.log('Layer added:', baseUrl, 'Layer ID:', layerId);
    }

    async queryAtPoint(latlng) {
        const status = document.getElementById('status');
        const results = document.getElementById('results');

        status.textContent = 'Querying...';
        results.innerHTML = '<div class="loading"><div class="spinner"></div>Querying features...</div>';

        try {
            // Extract base URL and layer ID
            const match = this.currentServiceUrl.match(/(.*\/MapServer)\/(\d+)/);
            if (!match) {
                throw new Error('Invalid MapServer URL format');
            }

            const baseUrl = match[1];
            const layerId = match[2];

            // Leaflet's latlng is always in WGS84 (EPSG:4326), regardless of map CRS
            const queryLng = latlng.lng;
            const queryLat = latlng.lat;

            // Get map bounds (in WGS84/EPSG:4326)
            const bounds = this.map.getBounds();
            const size = this.map.getSize();

            // Determine which spatial reference to use
            // For Web Mercator services, we can either:
            // 1. Pass WGS84 coordinates with sr=4326
            // 2. Convert to Web Mercator and pass with sr=3857
            // Most services accept WGS84 input regardless of their native SR
            const useSR = 4326;

            // Build identify parameters
            const params = new URLSearchParams({
                f: 'json',
                geometry: `${queryLng},${queryLat}`,
                geometryType: 'esriGeometryPoint',
                sr: useSR.toString(),
                layers: `all:${layerId}`,
                tolerance: '5',
                mapExtent: `${bounds.getWest()},${bounds.getSouth()},${bounds.getEast()},${bounds.getNorth()}`,
                imageDisplay: `${size.x},${size.y},96`,
                returnGeometry: 'false'
            });

            const identifyUrl = `${baseUrl}/identify?${params}`;
            console.log('Identify URL:', identifyUrl);
            console.log('Query coordinates (WGS84):', queryLng, queryLat);
            console.log('Layer SR:', this.layerSR, 'Query SR:', useSR);

            const response = await fetch(identifyUrl);

            if (!response.ok) {
                throw new Error(`HTTP error! status: ${response.status}`);
            }

            const data = await response.json();

            if (data.error) {
                throw new Error(data.error.message || 'Query failed');
            }

            // Convert identify results to GeoJSON-like format
            const featureCollection = {
                features: (data.results || []).map(result => ({
                    properties: result.attributes,
                    layerName: result.layerName
                }))
            };

            this.displayResults(featureCollection, latlng);

        } catch (error) {
            console.error('Error querying:', error);
            this.showError(`Query failed: ${error.message}`);
        }
    }

    displayResults(featureCollection, latlng) {
        const status = document.getElementById('status');
        const results = document.getElementById('results');

        if (!featureCollection.features || featureCollection.features.length === 0) {
            status.textContent = 'No features found at this location';
            results.innerHTML = `
                <div class="info-message">
                    No features found at this location.<br>
                    Coordinates: ${latlng.lng.toFixed(6)}, ${latlng.lat.toFixed(6)}
                </div>
            `;
            return;
        }

        status.textContent = `Found ${featureCollection.features.length} feature(s)`;

        let html = '';

        featureCollection.features.forEach((feature, index) => {
            const properties = feature.properties;

            html += `
                <div class="result-table">
                    <table>
                        <thead>
                            <tr>
                                <th colspan="2">Feature ${index + 1} of ${featureCollection.features.length}</th>
                            </tr>
                            <tr>
                                <th>Field</th>
                                <th>Value</th>
                            </tr>
                        </thead>
                        <tbody>
            `;

            // Get field information from layer metadata if available
            const fields = this.layerMetadata?.fields || [];
            const fieldAliases = {};
            fields.forEach(field => {
                fieldAliases[field.name] = field.alias || field.name;
            });

            // Display all properties
            for (const [key, value] of Object.entries(properties)) {
                const displayName = fieldAliases[key] || key;
                const displayValue = value !== null && value !== undefined ? value : '(null)';

                html += `
                    <tr>
                        <td><strong>${this.escapeHtml(displayName)}</strong></td>
                        <td>${this.escapeHtml(String(displayValue))}</td>
                    </tr>
                `;
            }

            html += `
                        </tbody>
                    </table>
                </div>
            `;
        });

        results.innerHTML = html;
    }

    showError(message) {
        const status = document.getElementById('status');
        const results = document.getElementById('results');

        status.textContent = 'Error';
        results.innerHTML = `<div class="error-message">${this.escapeHtml(message)}</div>`;
    }

    escapeHtml(text) {
        const div = document.createElement('div');
        div.textContent = text;
        return div.innerHTML;
    }
}

// Initialize the app when DOM is ready
document.addEventListener('DOMContentLoaded', () => {
    new ESRIMapServerViewer();
});
