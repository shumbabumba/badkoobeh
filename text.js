// Wind speed of 1 m/sec equals 1 screen pixel/sec
const WIND_SPEED_TO_PIXEL_SPEED = 1;

// Randomize the fragment order with the Fisher-Yates shuffle algorithm
function shuffle(text) {
    for (let i = text.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [text[i], text[j]] = [text[j], text[i]];
    }
    // Return the now-shuffled array 
    return text;
}

// Define text manager that spawns and animates fragments
function TextManager(map, text, originLatLng, options) {
    this.map = map;
    // Copy and shuffle the input text 
    this.text = shuffle(text.slice());
    this.origin = originLatLng;
    // Combine default settings with any settings supplied by the caller
    this.opts = Object.assign({
        // Set the time between fragment spawns in milliseconds
        spawnInterval: 1200,
        // Set the default upper limit on simultaneously active fragments
        maxFragments: 105,
        // Set each fragment's lifespan in seconds
        baseLifespan: 125,
        // Set the maximum random percentage by which wind speed can vary per fragment
        speedJitter: 0.18,
    }, options);
    // Convert the configured lifespan from seconds to milliseconds
    this.lifespanMilliseconds = this.opts.baseLifespan * 1000;
    // Calculate how many fragments can spawn during one fragment's lifespan
    const capacityForContinuousSpawning = Math.ceil(this.lifespanMilliseconds / this.opts.spawnInterval);
    // Check whether the preconfigured capacity would prevent the timer from spawning continuously
    if (this.opts.maxFragments < capacityForContinuousSpawning) {
        // Raise the limit so active fragments do not block later scheduled spawns
        this.opts.maxFragments = capacityForContinuousSpawning;
    }
    // Keep the shared weather manager, or use null when none was provided
    this.weather = this.opts.weather || null;
    // Initialize empty active fragments array
    this.fragments = [];
    // Start the index used to cycle through the shuffled text array at zero
    this._nextIndex = 0;
    // Start with no leftover milliseconds accumulated toward the next spawn
    this._accumulator = 0;
    // Record when local wind information was last printed to the console
    this._lastWindLogAt = 0;
    // Track whether the current fragment-capacity warning has already been printed
    this._capacityWarning = false;
    // Record when the simulation entered a paused state
    this._pausedAt = null;
    // Track whether a weather update is pending after a page becomes visible
    this._resumePending = false;
    // Keep a reference to the promise returned by weather.update() while it is in progress
    this._resumePromise = null;
    // Mark the animation loop as not yet started
    this._started = false;
}

// Create and register one fragment element
TextManager.prototype._spawnFragment = function () {
    // Refuse to create another fragment when the active count has reached its limit
    if (this.fragments.length >= this.opts.maxFragments) {
        // Print the capacity warning only once while the limit continues to be reached
        if (!this._capacityWarning) {
            console.warn('BADKOOBEH fragment spawn reached its capacity', {
                activeFragments: this.fragments.length,
                maxFragments: this.opts.maxFragments
            });
            // Remember that the warning has been printed to avoid repeating it every frame
            this._capacityWarning = true;
        }
        // Stop this spawn attempt because there is no remaining capacity
        return;
    }
    // Allow a future capacity warning after the active count drops below the limit
    this._capacityWarning = false;
    // Select the next shuffled text item via post-increment and wrap back to the start after the last item
    const data = this.text[this._nextIndex++ % this.text.length];
    // Convert the item's text value to a string, or use empty string if it is missing
    const content = (data && data.text !== undefined) ? String(data.text) : '';
    // Create a new HTML div that will display the fragment
    const element = document.createElement('div');
    // Add the CSS class used to style all fragment elements
    element.className = 'fragment';
    // Put the fragment's text into the element as text
    element.textContent = content;
    // Position the element relative to its map container
    element.style.position = 'absolute';
    // Set its initial left and top offset to zero 
    element.style.left = '0px';
    element.style.top = '0px';
    // Prevent the fragment from intercepting mouse or touch input
    element.style.pointerEvents = 'none';
    // Keep the text on one line instead of wrapping within the map
    element.style.whiteSpace = 'nowrap';
    // Add the fragment element to the map's visible container
    this.map.getContainer().appendChild(element);
    // Convert the origin latitude and longitude to number
    const latitude = Number(this.origin.latitude);
    const longitude = Number(this.origin.longitude);
    // Convert the fixed geographical origin into a pixel position inside the map container
    const point = this.map.latLngToContainerPoint([latitude, longitude]);
    // Choose a stable per-fragment speed multiplier within the configured jitter range
    const speedJitter = 1 + (Math.random() * 2 - 1) * this.opts.speedJitter;
    // Create the state object that the animation loop will update for this fragment
    const fragment = {
        // Keep a reference to the DOM node so it can be moved and removed later
        element: element,
        // Store the fragment's initial horizontal and vertical position in container pixels
        x: point.x,
        y: point.y,
        // Store the same position geographically
        latitude: latitude,
        longitude: longitude,
        // Start with no horizontal and vertical velocity until the first wind lookup
        vx: 0,
        vy: 0,
        jitter: speedJitter,
        // Record creation time
        createdAt: performance.now(),
        lifespan: this.lifespanMilliseconds
    };
    // Place the new element at its origin using a CSS pixel translation
    element.style.transform = 'translate(' + fragment.x + 'px, ' + fragment.y + 'px)';
    // Add the new fragment object to the list processed by each animation update
    this.fragments.push(fragment);
};

// Define the method that removes one fragment from both page (HTML) and active list (Javascript)
TextManager.prototype._removeFragment = function (index) {
    // Get the fragment object at the requested array index
    const fragment = this.fragments[index];
    // Do nothing if that index does not contain a fragment
    if (!fragment) return;
    // If the fragment still has a DOM node attached to a parent
    if (fragment.element && fragment.element.parentNode) {
        // Ask the parent to remove the fragment's DOM node from the page 
        fragment.element.parentNode.removeChild(fragment.element);
    }
    // Remove the fragment object from active list 
    this.fragments.splice(index, 1);
};

// Define one movement update for a fragment using the wind at its current position
TextManager.prototype._moveFragment = function (fragment, deltaTime, timestamp) {
    // Convert the fragment's current container-pixel position back to geographical coordinates
    const location = this.map.containerPointToLatLng([fragment.x, fragment.y]);
    // Ask the shared weather manager for the wind at current location and timestamp
    const wind = this.weather ? this.weather.getWindAt(location.lat, location.lng, timestamp) : null;
    // If the weather field could not provide a wind estimate at current location and timestamp
    if (!wind) {
        // Limit unavailable-wind diagnostics to at most one message every 10 seconds
        if (timestamp - this._lastWindLogAt >= 10000) {
            // Save current log time so other fragments do not immediately print another message
            this._lastWindLogAt = timestamp;
            // Report the coordinates and time for which no wind estimate was available
            console.warn('BADKOOBEH wind unavailable at current fragment position', {
                latitude: Number(location.lat.toFixed(5)),
                longitude: Number(location.lng.toFixed(5)),
                timestamp: new Date(timestamp).toISOString()
            });
        }
        // Stop horizontal and vertical movement when no valid local wind vector exists
        fragment.vx = 0;
        fragment.vy = 0;
        // Retain the current geographical position even when local wind is unavailable
        fragment.latitude = location.lat;
        fragment.longitude = location.lng;
        // Skip the rest of this movement update because there is no wind to apply
        return;
    }
    // Convert eastward and northward wind speed into horizontal and vertical pixel velocity 
    const targetVx = wind.east * WIND_SPEED_TO_PIXEL_SPEED * fragment.jitter;
    const targetVy = -wind.north * WIND_SPEED_TO_PIXEL_SPEED * fragment.jitter;
    // Move horizontal and vertical velocity partway from its current value toward the local wind velocity
    fragment.vx += targetVx - fragment.vx;
    fragment.vy += targetVy - fragment.vy;
    // Advance horizontal and vertical position by their velocity multiplied by elapsed seconds
    fragment.x += fragment.vx * deltaTime;
    fragment.y += fragment.vy * deltaTime;
    // Update geographical position from the new pixel position so it can be restored after a map resize
    const updatedLocation = this.map.containerPointToLatLng([fragment.x, fragment.y]);
    fragment.latitude = updatedLocation.lat;
    fragment.longitude = updatedLocation.lng;
    // Print wind diagnostics no more often than once every 10 seconds
    if (timestamp - this._lastWindLogAt >= 10000) {
        // Save the current timestamp as last wind log
        this._lastWindLogAt = timestamp;
        // Reconstruct the total wind speed from its east and north components
        const speed = Math.hypot(wind.east, wind.north);
        // Reconstruct wind direction, unless speed is zero
        const direction = speed === 0 ? null
            // Convert the vector's angle to a compass bearing from zero to 359.9 degrees
            : (Math.atan2(-wind.east, -wind.north) * 180 / Math.PI + 360) % 360;
        // Print the local wind, location, and resulting on-screen velocity for debugging
        console.info('BADKOOBEH current local wind', {
            latitude: Number(location.lat.toFixed(4)),
            longitude: Number(location.lng.toFixed(4)),
            speed: Number(speed.toFixed(2)),
            direction: direction === null ? null : Number(direction.toFixed(1)),
            eastMetersPerSecond: Number(wind.east.toFixed(2)),
            northMetersPerSecond: Number(wind.north.toFixed(2)),
            velocity: {
                x: Number(fragment.vx.toFixed(2)),
                y: Number(fragment.vy.toFixed(2))
            }
        });
    }
};

// Apply the fragment's current position and age-based appearance to its HTML element
TextManager.prototype._renderFragment = function (fragment, visualTime) {
    // Find the fragment's age using the supplied simulation time
    const age = Math.max(0, visualTime - fragment.createdAt);
    // Express its age as a fraction of its full lifespan
    const lifeRatio = age / fragment.lifespan;
    // Fade the fragment as it approaches the end of its lifespan
    const opacity = Math.max(0, 1 - lifeRatio);
    // Shrink the fragment by up to 12 percent as it ages
    const scale = 1 - 0.12 * Math.min(1, lifeRatio);
    // Apply pixel position, scale and opacity to the HTML element 
    fragment.element.style.transform = 'translate(' + fragment.x + 'px, ' + fragment.y + 'px) scale(' + scale + ')';
    fragment.element.style.opacity = opacity;
};

// Define single animation frame
TextManager.prototype._update = function (now) {
    // Calculate seconds elapsed since the previous animation update
    const deltaTime = Math.max(0, (now - this._lastTime) / 1000);
    // Save current frame time for calculating next update's elapsed seconds
    this._lastTime = now;
    // Save the current wall-clock time for wind lookups and logging 
    const simulationTime = Date.now();
    // Go through active fragments in reverse order
    for (let i = this.fragments.length - 1; i >= 0; i--) {
        const fragment = this.fragments[i];
        // Calculate current fragment's age in milliseconds from its creation time
        const age = now - fragment.createdAt;
        // Remove an expired fragment from the screen and active list
        if (age >= fragment.lifespan) {
            this._removeFragment(i);
            // Skip movement and visual updates for expired fragment
            continue;
        }
        // Update the fragment's position using wind at its current position
        this._moveFragment(fragment, deltaTime, simulationTime);
        // Render the moved fragment with its current age-based appearance
        this._renderFragment(fragment, now);
    }
    // Accumulate elapsed milliseconds so spawning remains tied to the configured interval
    this._accumulator += deltaTime * 1000;
    // Spawn at most once in this update and discard missed intervals after a delayed frame
    if (this._accumulator >= this.opts.spawnInterval) {
        this._accumulator %= this.opts.spawnInterval;
        this._spawnFragment();
    }
};

// Keep active fragments frozen during a hidden period
TextManager.prototype._finishResume = function () {
    // Record the current high-resolution time as the moment of resuming
    const resumedAt = performance.now();
    // If the simulation has been paused
    if (this._pausedAt !== null) {
        const pausedDuration = Math.max(0, resumedAt - this._pausedAt);
        // Increment each fragment's creation time by the pause duration so that its age stays the same
        for (let i = 0; i < this.fragments.length; i++) {
            this.fragments[i].createdAt += pausedDuration;
        }
    }
    // Clear the paused timestamp and resume-pending flag 
    this._pausedAt = null;
    this._resumePending = false;
    // Measure last animation frame time from the moment of resuming
    this._lastTime = resumedAt;
    // Ignore any leftover milliseconds accumulated toward the next spawn 
    this._accumulator = 0;
};

// Refresh weather only when the cached grid no longer covers the current time
TextManager.prototype._resumeWhenWeatherReady = function () {
    // If the shared weather manager is missing
    if (!this.weather) {
        // Mark the simulation as waiting for a weather refresh to complete
        this._resumePending = true;
        console.error('Simulation remains paused because the weather manager is unavailable.');
        // Show the existing error prompt for failed resume request if it was provided and the page is still visible
        if (!document.hidden && typeof this.opts.onWeatherError === 'function') {
            this.opts.onWeatherError();
        }
        return;
    }
    // Resume immediately when the cached grid can answer for the current time
    if (this.weather.hasTimeCoverage(Date.now())) {
        this._finishResume();
        return;
    }
    // Otherwise, mark the simulation as waiting for a weather refresh to complete
    this._resumePending = true;
    // If a weather refresh is already in progress, do not start another one
    if (this._resumePromise) return;
    // Ask the weather manager to update its cached grid and wait for the result
    this._resumePromise = this.weather.update().then((result) => {
        // Clear the reference to the promise so a future update can be requested if needed
        this._resumePromise = null;
        // If the weather update did not succeed and the cached grid does not cover the current time
        if (!result.success || !this.weather.hasTimeCoverage(Date.now())) {
            console.error('Simulation remains paused because current wind data is unavailable.', result.error);
            // Show the existing error prompt for failed resume request if it was provided and the page is still visible
            if (!document.hidden && typeof this.opts.onWeatherError === 'function') {
                this.opts.onWeatherError();
            }
            return;
        }
        // Resume the simulation when the weather grid is now available for the current time
        if (!document.hidden) this._finishResume();
    });
};

// Define the method that starts the animation loop and visibility handling
TextManager.prototype.start = function () {
    // Avoid starting a second animation loop if this manager is already started
    if (this._started) return;
    // Otherwise, mark the manager as started 
    this._started = true;
    // Reset the last animation frame time to the current high-resolution timestamp
    this._lastTime = performance.now();
    // If start() is called while the page is hidden, record the paused timestamp
    if (document.hidden) this._pausedAt = this._lastTime;
    // Define a function that handles visibility changes
     const handleVisibilityChange = () => {
        // When the page becomes hidden, pause the animation and record the paused timestamp
        if (document.hidden) {
            // Record the high-resolution timestamp only if the simulation was not already paused to avoid overwriting the original pause time
            if (this._pausedAt === null) this._pausedAt = performance.now();
            // Reset the last animation frame time and spawn accumulator so the next visible frame starts fresh
            this._lastTime = performance.now();
            this._accumulator = 0;
        } 
        // When the page becomes visible, resume the animation 
            else {
            this._resumeWhenWeatherReady();
        }
    };
    // Define a function that handles map resize events
    const handleMapResize = () => {
        const now = performance.now();
        // Use the paused timestamp if the simulation is currently paused, otherwise use the current time
        const visualTime = this._pausedAt === null ? now : this._pausedAt;
        // Reproject each fragment's geographical position into a pixel position inside the map container
        for (let i = 0; i < this.fragments.length; i++) {
            const fragment = this.fragments[i];
            const point = this.map.latLngToContainerPoint([fragment.latitude, fragment.longitude]);
            fragment.x = point.x;
            fragment.y = point.y;
            // Reapply the fragment's current pixel position and age-based appearance to its HTML element
            this._renderFragment(fragment, visualTime);
        }
    };
    // Listen for browser visibility changes so animation timing can be reset appropriately
    document.addEventListener('visibilitychange', handleVisibilityChange);
    // When Leaflet triggers a map resize event, reapply positions and appearances 
    this.map.on('resize', handleMapResize);
    // Detect embedded-container resizes that may not trigger a browser window resize event
    if (typeof ResizeObserver !== 'undefined') {
        this._mapResizeObserver = new ResizeObserver(() => {
            this.map.invalidateSize({ animate: false });
        });
        this._mapResizeObserver.observe(this.map.getContainer());
    }
    // If the simulation is already waiting for a weather refresh, check whether it can now resume
    if (this._resumePending && !document.hidden) this._resumeWhenWeatherReady();
    // Create one animation-frame callback that keeps the simulation updating
    const frame = (now) => {
        // Run normal frames only while visible and not waiting for a weather refresh
        if (!document.hidden && !this._resumePending) {
            this._update(now);
        } 
        // Ask the browser to call this animation callback again for the next frame
        requestAnimationFrame(frame);
    };
    // Request the first animation frame, which starts the recurring update loop
    requestAnimationFrame(frame);
};
