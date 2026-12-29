import { onTestFinished, vi } from 'vitest'

function stubElementMethod(name: 'showPopover' | 'hidePopover' | 'scrollIntoView', value: (this: HTMLElement) => void) {
  const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, name)
  // Keep the methods available through React unmount, then restore even inherited or absent methods
  onTestFinished(() => {
    if (original) Object.defineProperty(HTMLElement.prototype, name, original)
    else Reflect.deleteProperty(HTMLElement.prototype, name)
  })
  Object.defineProperty(HTMLElement.prototype, name, { configurable: true, value })
}

export function stubScrollIntoView(scroll = vi.fn()) {
  stubElementMethod('scrollIntoView', scroll)
}

export function stubPopovers(scheduleFrame: typeof window.requestAnimationFrame = callback => { callback(performance.now()); return 0 }) {
  const open = new WeakSet<HTMLElement>()
  stubElementMethod('showPopover', function () { open.add(this) })
  stubElementMethod('hidePopover', function () { open.delete(this) })
  const matches = HTMLElement.prototype.matches
  vi.spyOn(HTMLElement.prototype, 'matches').mockImplementation(function (this: HTMLElement, selector) {
    return selector === ':popover-open' ? open.has(this) : matches.call(this, selector)
  })
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation(scheduleFrame)
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
}
