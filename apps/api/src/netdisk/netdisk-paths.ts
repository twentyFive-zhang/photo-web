/**
 * 网盘母版落点（ADR 0008）：新上传统一落
 * /apps/{应用名}/library/{username}/{publicId}.{ext}（主租户 username = admin）。
 * 存量主租户母版在 library/{publicId}.{ext} 原地不动——目录结构无语义，
 * 扫描按 fsId 兼容新旧两种落点。
 * shared 里的 sanitizeNetdiskName 仅服务于网盘直接管理通道（JIANGLIUER-94
 * 新建文件夹/直接上传的文件名清洗），与本模块无关。
 */
export const NETDISK_LIBRARY_DIR = "library";

/** 推送母版落点文件名：{publicId}.{ext}（ext 从 originalKey 推导）。 */
export function netdiskLibraryFilename(input: {
  publicId: string;
  originalKey: string;
}): string {
  const ext = input.originalKey.split(".").pop() ?? "bin";
  return `${input.publicId}.${ext}`;
}

/** 推送母版完整落点：/apps/{应用名}/library/{username}/{publicId}.{ext}。 */
export function netdiskLibraryPath(input: {
  appDir: string;
  username: string;
  publicId: string;
  originalKey: string;
}): string {
  return `${input.appDir}/${NETDISK_LIBRARY_DIR}/${input.username}/${netdiskLibraryFilename(
    {
      publicId: input.publicId,
      originalKey: input.originalKey,
    },
  )}`;
}
