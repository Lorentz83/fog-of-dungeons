// Setup for the unit tests (jsdom + jest-canvas-mock).
//
// jest-canvas-mock does not implement the whole Canvas2D API: anything the
// code under test calls but the mock doesn't provide must be shimmed here.

// CanvasRenderingContext2D.reset() is used by the painter to clear the
// composite operation and the filter set while defogging.
if (typeof CanvasRenderingContext2D !== 'undefined' &&
    typeof (CanvasRenderingContext2D.prototype as any).reset !== 'function') {
    (CanvasRenderingContext2D.prototype as any).reset = function () { /* noop */ };
}
