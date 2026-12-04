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
    // Store the visibility event handler so it can later be removed
    this._handleVisibilityChange = null;
    // Record when the simulation entered a paused state
    this._pausedAt = null;
    // Keep the animation paused while waiting for usable current weather data
    this._resumePending = false;
    // Keep a reference to the promise returned by weather.update() while it is in progress
    this._resumePromise = null;
    // Mark the animation loop as not running until start() is called
    this._running = false;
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
    // Convert the fixed geographic origin into a pixel position inside the map container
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
            latitude: Number(location.lat.toFixed(2)),
            longitude: Number(location.lng.toFixed(2)),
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

// Define the method that advances spawning, movement, age, opacity, and scale for a frame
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
        // Convert the fragment's age into a fraction of its full lifespan
        const lifeRatio = age / fragment.lifespan;
        // Fade the fragment linearly from full opacity to transparent as it ages
        const opacity = Math.max(0, 1 - lifeRatio);
        // Shrink the fragment by up to 12 percent over its lifespan
        const scale = 1 - 0.12 * Math.min(1, lifeRatio);
        // Apply its current pixel position and age-based scale through a CSS transform
        fragment.element.style.transform = 'translate(' + fragment.x + 'px, ' + fragment.y + 'px) scale(' + scale + ')';
        // Apply the calculated age-based opacity 
        fragment.element.style.opacity = opacity;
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
        if (this._running && !document.hidden) this._finishResume();
    });
};

// Define the method that starts the animation loop and visibility handling
TextManager.prototype.start = function () {
    // Avoid starting a second animation loop if this manager is already running
    if (this._running) return;
    // Otherwise, mark the manager as running so the animation callback will continue scheduling frames
    this._running = true;
    // Reset the last animation frame time to the current high-resolution timestamp
    this._lastTime = performance.now();
    // If start() is called while the page is hidden, record the paused timestamp
    if (document.hidden) this._pausedAt = this._lastTime;
    // Handles visibility after the page is hidden or shown, pausing or resuming the animation as appropriate
    this._handleVisibilityChange = () => {
        // When the page becomes hidden, pause the animation and record the paused timestamp
        if (document.hidden) {
            if (this._pausedAt === null) this._pausedAt = performance.now();
            // Reset the last animation frame time and spawn accumulator so the next visible frame starts fresh
            this._lastTime = performance.now();
            this._accumulator = 0;
        } 
        // When the page becomes visible and animation is running, resume the animation 
            else if (this._running) {
            this._resumeWhenWeatherReady();
        }
    };
    // Listen for browser visibility changes so animation timing can be reset appropriately
    document.addEventListener('visibilitychange', this._handleVisibilityChange);
    if (this._resumePending && !document.hidden) this._resumeWhenWeatherReady();
    // Create one animation-frame callback that keeps the simulation updating.
    const frame = (now) => {
        // Stop scheduling frames after stop() changes the running flag.
        if (!this._running) return;
        // Run normal frames only while visible and not waiting for a weather refresh.
        if (!document.hidden && !this._resumePending) {
            // Advance fragment creation, motion, lifetime, and appearance for this frame.
            this._update(now);
        } else {
            // Keep animation clocks paused while hidden or waiting for current weather.
            this._lastTime = now;
            this._accumulator = 0;
        }
        // Ask the browser to call this animation callback again for the next frame.
        requestAnimationFrame(frame);
    };
    // Request the first animation frame, which starts the recurring update loop.
    requestAnimationFrame(frame);
};

// Define the method that stops the animation loop and removes all active fragments.
TextManager.prototype.stop = function () {
    // Mark the manager stopped so any later animation callback exits without rescheduling.
    this._running = false;
    // Check whether a visibility event handler was previously installed.
    if (this._handleVisibilityChange) {
        // Remove the handler so this stopped manager no longer listens for tab changes.
        document.removeEventListener('visibilitychange', this._handleVisibilityChange);
        // Clear the saved function reference to show there is no registered handler.
        this._handleVisibilityChange = null;
    }
    // Walk backward through active fragments so each can safely be removed from the array.
    for (let i = this.fragments.length - 1; i >= 0; i--) {
        // Remove this fragment's DOM element and state from the manager.
        this._removeFragment(i);
    }
};
