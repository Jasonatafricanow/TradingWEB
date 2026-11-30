"use client";

import { useEffect, useState } from "react";

/** 前台展示用的"事实数字"：一律来自真实接口，不写死在文案里。 */
export interface StorefrontZone {
  id: string;
  name: string;
  name_en?: string | null;
  base_rate: string | number;
  free_shipping_min: string | number | null;
}

export interface StorefrontFacts {
  loaded: boolean;
  total: number | null;
  byType: { physical: number | null; service: number | null; virtual: number | null };
  zones: StorefrontZone[] | null;
}

const EMPTY: StorefrontFacts = {
  loaded: false,
  total: null,
  byType: { physical: null, service: null, virtual: null },
  zones: null,
};

async function countProducts(type?: string): Promise<number | null> {
  try {
    const qs = new URLSearchParams({ limit: "1" });
    if (type) qs.set("type", type);
    const res = await fetch(`/api/products?${qs}`);
    if (!res.ok) return null;
    const json = await res.json();
    return typeof json.total === "number" ? json.total : null;
  } catch {
    return null;
  }
}

async function loadZones(): Promise<StorefrontZone[] | null> {
  try {
    const res = await fetch("/api/delivery-zones");
    if (!res.ok) return null;
    const json = await res.json();
    return Array.isArray(json.data) ? json.data : null;
  } catch {
    return null;
  }
}

export function useStorefrontFacts(): StorefrontFacts {
  const [facts, setFacts] = useState<StorefrontFacts>(EMPTY);

  useEffect(() => {
    let alive = true;
    Promise.all([
      countProducts(),
      countProducts("physical"),
      countProducts("service"),
      countProducts("virtual"),
      loadZones(),
    ]).then(([total, physical, service, virtual, zones]) => {
      if (!alive) return;
      setFacts({ loaded: true, total, byType: { physical, service, virtual }, zones });
    });
    return () => {
      alive = false;
    };
  }, []);

  return facts;
}
