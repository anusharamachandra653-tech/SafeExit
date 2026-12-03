import 'leaflet/dist/leaflet.css';
import './globals.css';

export const metadata = {
  title: 'SafeExit',
  description: 'Multi-agent safe-route recommendations for New York City.',
  manifest: '/manifest.webmanifest',
  appleWebApp: { capable: true, title: 'SafeExit', statusBarStyle: 'black-translucent' },
  icons: { icon: '/icon.svg', apple: '/icon.svg' },
};

export const viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
  themeColor: '#0B1630',
};

export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
