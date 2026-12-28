import { API_BASE } from './api';

// The height the embed snippet keeps free (min-height), so the text under an
// embed does not jump when it is drawn. A booking page: its calendar with a
// month's times on a wide page (it is taller on a phone, where the page
// grows once). A form: drawn once, unseen, and measured.
export const BOOKING_HEIGHT = 560;

export async function formHeight(key: string): Promise<number | null> {
  const [{ injectFormCss, renderForm }, { publicApi }] = await Promise.all([import('../public/form-renderer'), import('../public/public-api')]);
  const form = await publicApi(API_BASE).form(key).catch(() => null);
  if (!form) return null; // a draft
  const box = document.createElement('div');
  box.style.cssText = 'position:fixed;left:-10000px;top:0;width:560px;visibility:hidden';
  box.inert = true;
  document.body.append(box);
  try {
    injectFormCss();
    renderForm(box, { apiBase: API_BASE, key: 'preview', form, preview: true, params: new URLSearchParams() });
    return Math.floor(box.offsetHeight / 10) * 10 || null;
  } finally {
    box.remove();
  }
}
