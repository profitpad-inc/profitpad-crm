// Links that must open in the phone's own browser, as a new tab. In the
// installed iPhone app (home screen), every crm.profitpad.com address is in
// the app's scope, so target="_blank" opens it in the app's own sheet, not
// Safari. The x-safari-https:// form hands the address to Safari instead
// (iOS 17 and later; Apple does not document it).
const iosHomeScreenApp = () => (navigator as Navigator & { standalone?: boolean }).standalone === true;

export function browserLink(url: string) {
  const href = new URL(url, window.location.href).href;
  if (iosHomeScreenApp()) return { href: `x-safari-${href}` };
  return { href, target: '_blank', rel: 'noreferrer' };
}

// An iPhone or iPad where the CRM is not in Chrome itself: as the home screen
// app, or in Safari. (An iPad says it is a Mac, with a touch screen.)
export const iosWithoutChrome = (): boolean =>
  (/iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1)) && !/CriOS/.test(navigator.userAgent);

// Opens an https address in Chrome on an iPhone, when it is installed
export const chromeLink = (url: string) => ({ href: url.replace(/^https:/, 'googlechromes:') });
