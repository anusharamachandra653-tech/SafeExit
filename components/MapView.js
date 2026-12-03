'use client';

// Leaflet + OpenStreetMap map. Leaflet touches `window`, so it is imported only in the browser.

import { useEffect, useRef } from 'react';
import { LEG_COLOR } from '../lib/client/presets.js';

const TILE_URL = process.env.NEXT_PUBLIC_TILE_URL || 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';

export default function MapView({ routes = [], selectedId, markers = [], position, follow = false, fitKey, height = 260, onSelect }) {
  const el = useRef(null);
  const map = useRef(null);
  const L = useRef(null);
  const layers = useRef(null);
  const posLayer = useRef(null);
  const lastFit = useRef(null);

  useEffect(() => {
    let cancelled = false;
    import('leaflet').then((mod) => {
      if (cancelled || !el.current || map.current) return;
      L.current = mod.default || mod;
      map.current = L.current.map(el.current, { zoomControl: false, attributionControl: true }).setView([40.758, -73.958], 15);
      L.current
        .tileLayer(TILE_URL, { maxZoom: 19, attribution: '&copy; OpenStreetMap contributors' })
        .addTo(map.current);
      L.current.control.zoom({ position: 'bottomright' }).addTo(map.current);
      layers.current = L.current.layerGroup().addTo(map.current);
      posLayer.current = L.current.layerGroup().addTo(map.current);
      draw();
    });
    return () => {
      cancelled = true;
      if (map.current) {
        map.current.remove();
        map.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function draw() {
    if (!map.current || !L.current) return;
    const Lf = L.current;
    layers.current.clearLayers();
    const bounds = [];
    // Draw the selected route last so it sits on top.
    const ordered = [...routes.filter((r) => r.id !== selectedId), ...routes.filter((r) => r.id === selectedId)];
    for (const r of ordered) {
      const active = r.id === selectedId;
      for (const leg of r.legs) {
        if (leg.coords.length < 2) continue;
        const line = Lf.polyline(leg.coords, {
          color: active ? LEG_COLOR[leg.type] || '#5EE6B8' : '#8796AA',
          weight: active ? 6 : 4,
          opacity: active ? 0.95 : 0.45,
          dashArray: leg.approximate ? '8 8' : null,
        });
        if (onSelect) line.on('click', () => onSelect(r.id));
        line.addTo(layers.current);
        leg.coords.forEach((c) => bounds.push(c));
      }
    }
    for (const m of markers) {
      Lf.circleMarker([m.lat, m.lon], { radius: 8, color: '#0B1630', weight: 3, fillColor: m.color || '#5EE6B8', fillOpacity: 1 })
        .bindTooltip(m.label || '', { direction: 'top' })
        .addTo(layers.current);
      bounds.push([m.lat, m.lon]);
    }
    if (bounds.length && lastFit.current !== fitKey) {
      map.current.fitBounds(bounds, { padding: [28, 28] });
      lastFit.current = fitKey;
    }
  }

  useEffect(draw); // redraw on every prop change (cheap at this scale)

  useEffect(() => {
    if (!map.current || !L.current || !posLayer.current) return;
    posLayer.current.clearLayers();
    if (!position) return;
    const Lf = L.current;
    if (position.accuracy) {
      Lf.circle([position.lat, position.lon], { radius: Math.min(position.accuracy, 200), color: '#7FD1FF', weight: 1, fillOpacity: 0.12 }).addTo(posLayer.current);
    }
    Lf.circleMarker([position.lat, position.lon], { radius: 9, color: '#ffffff', weight: 3, fillColor: '#2F80ED', fillOpacity: 1 }).addTo(posLayer.current);
    if (follow) map.current.setView([position.lat, position.lon], Math.max(map.current.getZoom(), 16), { animate: true });
  }, [position, follow]);

  return <div ref={el} className="map" style={{ height }} />;
}
