import type { MapFull, MapSummary } from "./api";

/** 画面を行き来しても待たないための、手元の控え */
export const mapCache = new Map<string, MapFull>();
export let listCache: MapSummary[] | null = null;

export function setListCache(v: MapSummary[] | null) {
  listCache = v;
}
