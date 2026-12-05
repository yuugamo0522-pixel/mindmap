import type { MapRoom } from "./room";

export interface Env {
  DB: D1Database;
  /** マップ1枚ごとの部屋(みんなで同時に書く) */
  ROOMS: DurableObjectNamespace<MapRoom>;
  AI: Ai;
  ASSETS: Fetcher;
  /** Google の OAuth クライアント ID(公開してよい値) */
  GOOGLE_CLIENT_ID: string;
  AI_MODEL: string;
  /** 1人1日の AI の回数の上限 */
  AI_DAILY_LIMIT?: string;
  /** カンマ区切り。入っていれば、この Google アカウントだけ入れる(無ければ、だれでも) */
  ALLOWED_EMAILS?: string;
  /** "1" の時だけ、localhost で試し用ログインを開ける(本番では入れない) */
  DEV_LOGIN?: string;
  /** "1" の時だけ(手元のテスト)、AI を呼ばずに決まった答えを返す */
  AI_MOCK?: string;
}

export interface User {
  id: string;
  email: string;
  name: string;
  picture: string;
}

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
