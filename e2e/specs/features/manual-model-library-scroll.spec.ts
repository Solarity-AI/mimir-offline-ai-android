import {Gestures} from '../../helpers/gestures';
import {byTestId, byText} from '../../helpers/selectors';

declare const driver: WebdriverIO.Browser;

describe('Models library', () => {
  it('reaches both ends of the 33-model catalog using only finger swipes', async () => {
    const entry = await driver.$(byTestId('switch-model'));
    await entry.waitForDisplayed();
    await entry.click();
    const top = await driver.$(byText('Uncensored'));
    await top.waitForDisplayed();
    const count = await driver.$(byTestId('library-count'));
    const counts = (await count.getText()).match(/^(\d+) of (\d+)$/);
    expect(Number(counts?.[1])).toBeGreaterThanOrEqual(33);
    const folder = await driver.$(byTestId('open-folder'));
    expect(await folder.isDisplayed()).toBe(false);
    for (let i = 0; i < 70 && !(await folder.isDisplayed()); i++) {
      await Gestures.swipeUp();
    }
    expect(await folder.isDisplayed()).toBe(true);
    expect(await top.isDisplayed()).toBe(false);
    for (let i = 0; i < 70 && !(await top.isDisplayed()); i++) {
      await Gestures.swipeDown();
    }
    expect(await top.isDisplayed()).toBe(true);
    expect(await folder.isDisplayed()).toBe(false);
  });
});
