// The web app manifest. Behind Access like every page, which is why the
// layout links it with its cookie. Both colours are the light paper; once a
// page has loaded, the layout's theme-color tags colour the status bar for
// either scheme.
import { staticBase } from './pages/layout.mjs';

export function manifest(version) {
  const icon = (name, size, purpose) => ({ src: `${staticBase(version)}icons/${name}`, sizes: `${size}x${size}`, type: 'image/png', purpose });
  return {
    id: '/',
    name: 'hushaut',
    short_name: 'hushaut',
    description: 'A small household app for two.',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    background_color: '#f3f1ec',
    theme_color: '#f3f1ec',
    icons: [icon('icon-192.png', 192, 'any'), icon('icon-512.png', 512, 'any'), icon('icon-maskable-512.png', 512, 'maskable')],
  };
}
