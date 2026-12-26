// Eén keer inloggen voor alle apps: de inlog van de beheerder staat ook in een cookie voor het hele domein
// (COOKIE_DOMAIN in wrangler.jsonc). Het dashboard, de trainingsapp en de habits-app lezen dezelfde cookie.
// JavaScript in de pagina kan er niet bij (HttpOnly); de app vraagt de sessie op via POST /api/session.
export const SHARED = '__Secure-apps';
const TOKEN = /^[\w-]{20,100}$/;

export const sharedCookie = (domain, value, seconds) =>
  `${SHARED}=${value}; Domain=${domain}; Max-Age=${seconds}; Path=/; HttpOnly; Secure; SameSite=Lax`;

// Het token uit de gedeelde cookie, of '' als die ontbreekt of er vreemd uitziet.
export function sharedToken(cookieHeader) {
  const hit = String(cookieHeader || '').split(/;\s*/).find(c => c.startsWith(SHARED + '='));
  const value = hit ? hit.slice(SHARED.length + 1) : '';
  return TOKEN.test(value) ? value : '';
}
