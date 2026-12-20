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
