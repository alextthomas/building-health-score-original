import { useEffect, useMemo } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import L from "leaflet";
import { Circle, MapContainer, Marker, Popup, TileLayer, useMap } from "react-leaflet";
import { Home } from "lucide-react";
import { dist } from "@/lib/utils";
import { CAT, TIER, type Cat, type Tier } from "./model";

export type Place = { id: string; cat: Cat; name: string; km: number; lat: number; lon: number; tier: Tier | null };

const iconCache = new Map<string, L.DivIcon>();
function pinIcon(cat: Cat, active: boolean) {
  const key = `${cat}-${active}`;
  if (!iconCache.has(key)) {
    const c = CAT[cat];
    const size = cat === "transit" ? 22 : 28;
    const svg = renderToStaticMarkup(<c.icon color="#fff" size={size * 0.55} strokeWidth={2.4} />);
    iconCache.set(key, L.divIcon({
      className: "", iconSize: [size, size], iconAnchor: [size / 2, size / 2], popupAnchor: [0, -size / 2],
      html: `<div class="map-pin${active ? " is-active" : ""}" style="width:${size}px;height:${size}px;background:${c.color}">${svg}</div>`,
    }));
  }
  return iconCache.get(key)!;
}
const homeIcon = L.divIcon({
  className: "", iconSize: [40, 40], iconAnchor: [20, 20],
  html: `<div class="map-pin" style="width:40px;height:40px;background:#1c1917;border-width:3px">${renderToStaticMarkup(<Home color="#fef3c7" size={20} strokeWidth={2.4} />)}</div>`,
});
function ringLabel(text: string) {
  return L.divIcon({ className: "", iconSize: [0, 0], html: `<div class="ring-label" style="transform:translate(-50%,-50%)">${text}</div>` });
}

function FitView({ lat, lon, places }: { lat: number; lon: number; places: Place[] }) {
  const map = useMap();
  useEffect(() => {
    const near = places.filter((p) => p.km <= 6);
    const radiusKm = Math.min(6, Math.max(1.3, ...near.map((p) => p.km)));
    const d = radiusKm / 111, dl = d / Math.cos((lat * Math.PI) / 180);
    map.fitBounds([[lat - d, lon - dl], [lat + d, lon + dl]], { padding: [20, 20] });
  }, [lat, lon]);
  return null;
}
function FlyTo({ target }: { target: Place | null }) {
  const map = useMap();
  useEffect(() => { if (target) map.panTo([target.lat, target.lon], { animate: true }); }, [target?.id]);
  return null;
}

export function NeighborhoodMap({ lat, lon, places, activeId, onSelect, rings = [1, 5] }:
  { lat: number; lon: number; places: Place[]; activeId: string | null; onSelect: (id: string | null) => void; rings?: number[] }) {
  const active = useMemo(() => places.find((p) => p.id === activeId) || null, [places, activeId]);
  const ringStyle = [TIER.walk, TIER.drive];
  return (
    <MapContainer center={[lat, lon]} zoom={14} scrollWheelZoom={false} className="h-[460px] w-full" attributionControl>
      {/* OSM's tile policy requires a Referer; the app sends no-referrer globally, so opt tiles in (origin only). */}
      <TileLayer url="https://tile.openstreetmap.org/{z}/{x}/{y}.png" maxZoom={19} referrerPolicy="strict-origin-when-cross-origin"
        attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors' />
      <FitView lat={lat} lon={lon} places={places} />
      <FlyTo target={active} />
      {rings.map((km, i) => (
        <Circle key={km} center={[lat, lon]} radius={km * 1000}
          pathOptions={{ color: ringStyle[i].hex, weight: 2, dashArray: "6 6", fillColor: ringStyle[i].hex, fillOpacity: i === 0 ? 0.07 : 0.03 }} />
      ))}
      {rings.map((km, i) => (
        <Marker key={`l${km}`} position={[lat + km / 111, lon]} icon={ringLabel(`${ringStyle[i].label} · ${dist(km)}`)} interactive={false} />
      ))}
      <Marker position={[lat, lon]} icon={homeIcon} zIndexOffset={2000}><Popup><b>This address</b></Popup></Marker>
      {places.map((p) => (
        <Marker key={p.id} position={[p.lat, p.lon]} icon={pinIcon(p.cat, p.id === activeId)} zIndexOffset={p.id === activeId ? 1500 : 0}
          eventHandlers={{ click: () => onSelect(p.id), popupclose: () => onSelect(null) }}>
          <Popup>
            <div className="text-xs font-semibold uppercase tracking-wide" style={{ color: CAT[p.cat].color }}>{CAT[p.cat].label}</div>
            <div className="text-[15px] font-semibold text-ink">{p.name}</div>
            <div className="mt-1 text-sm text-ink-2">{dist(p.km)} away{p.tier ? ` · ${TIER[p.tier].label.toLowerCase()}` : ""}</div>
          </Popup>
        </Marker>
      ))}
    </MapContainer>
  );
}
