// Calibration for zoom sliders. The slider domain is a position from 0
// (left end) to 100 (right end); its physical centre is position 50.
// Left of the centre the value goes linearly from valueLeft to 100, and
// right of the centre linearly from 100 to valueRight, so the centre of
// the bar is exactly 100% instead of (valueLeft + valueRight) / 2.

export function zoomSliderPosition(value: number, valueLeft: number, valueRight: number): number {
  const v = Math.min(valueRight, Math.max(valueLeft, value));
  return v <= 100 ? ((v - valueLeft) / (100 - valueLeft)) * 50 : 50 + ((v - 100) / (valueRight - 100)) * 50;
}

export function zoomSliderValue(position: number, valueLeft: number, valueRight: number): number {
  const p = Math.min(100, Math.max(0, position));
  return Math.round(p <= 50 ? valueLeft + (p / 50) * (100 - valueLeft) : 100 + ((p - 50) / 50) * (valueRight - 100));
}
