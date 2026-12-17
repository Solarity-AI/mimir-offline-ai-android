import {openAtPressPoint} from '../pressPoint';

describe('openAtPressPoint', () => {
  it('uses finite event coordinates directly when provided', () => {
    const open = jest.fn();
    openAtPressPoint({nativeEvent: {pageX: 120, pageY: 240}}, null, open);
    expect(open).toHaveBeenCalledWith({nativeEvent: {pageX: 120, pageY: 240}});
  });

  it('falls back to the center of the measured view when event has no coordinates', () => {
    const open = jest.fn();
    const view = {
      measure: (cb: any) => cb(0, 0, 100, 40, 20, 50),
    } as any;
    openAtPressPoint(undefined, view, open);
    expect(open).toHaveBeenCalledWith({nativeEvent: {pageX: 70, pageY: 70}});
  });

  it('does not call open with NaN when view.measure returns non-finite values', () => {
    const open = jest.fn();
    const view = {
      measure: (cb: any) =>
        cb(undefined, undefined, undefined, undefined, undefined, undefined),
    } as any;
    openAtPressPoint(undefined, view, open);
    expect(open).not.toHaveBeenCalled();
  });
});
