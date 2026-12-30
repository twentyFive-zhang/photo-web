import { CHAT_GUEST_ID_REGEX, chatNicknameSchema } from "@photo/shared";

/** 生成符合 CHAT_GUEST_ID_REGEX 的 UUID v4 访客标识。 */
export function generateGuestId(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.getRandomValues === "function"
  ) {
    crypto.getRandomValues(bytes);
  } else {
    for (let index = 0; index < bytes.length; index += 1) {
      bytes[index] = Math.floor(Math.random() * 256);
    }
  }
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = [...bytes].map((value) => value.toString(16).padStart(2, "0"));
  return [
    hex.slice(0, 4).join(""),
    hex.slice(4, 6).join(""),
    hex.slice(6, 8).join(""),
    hex.slice(8, 10).join(""),
    hex.slice(10, 16).join(""),
  ].join("-");
}

export interface ResolvedGuestIdentity {
  guestId: string | null;
  nickname: string | null;
  /** 存储的昵称存在但非法，调用方应从 localStorage 移除。 */
  clearStoredNickname: boolean;
  /** 昵称有效但 guestId 缺失/非法时新生成的 guestId，调用方应持久化写回。 */
  generatedGuestId: string | null;
}

/**
 * 解析 localStorage 中保存的访客身份：
 * - guestId 合法则保留，缺失/非法视为 null；
 * - 昵称经 chatNicknameSchema 校验，非法视为 null 并标记清理；
 * - 昵称有效但 guestId 缺失/非法时生成新 guestId，避免「有昵称无 guestId」时
 *   既不显示欢迎页也不建立连接的卡死态。
 */
export function resolveGuestIdentity(
  storedId: string | null,
  storedNickname: string | null,
  createGuestId: () => string = generateGuestId,
): ResolvedGuestIdentity {
  let guestId =
    storedId !== null && CHAT_GUEST_ID_REGEX.test(storedId) ? storedId : null;
  let nickname: string | null = null;
  let clearStoredNickname = false;
  if (storedNickname !== null) {
    const parsed = chatNicknameSchema.safeParse(storedNickname);
    if (parsed.success) {
      nickname = parsed.data;
    } else {
      clearStoredNickname = true;
    }
  }
  let generatedGuestId: string | null = null;
  if (nickname !== null && guestId === null) {
    generatedGuestId = createGuestId();
    guestId = generatedGuestId;
  }
  return { guestId, nickname, clearStoredNickname, generatedGuestId };
}
