/** 错误的原话去掉可能认出人的东西：电脑里的路径（带着用户名）、网址里的查询串、长串的凭证。 */
export function cleanMessage(text: string): string {
  return text
    .slice(0, 4000)
    .replace(/file:\/\/\/?[^\s"')]+/gi, "<path>")
    .replace(/\\\\[^\s\\"'<>|]+\\[^\n"'<>|]*/g, "<path>")
    .replace(/(?<![A-Za-z])[A-Za-z]:[\\/][^\n"'<>|]*/g, "<path>")
    .replace(/(^|[\s"'(])\/(Users|home|Volumes|mnt|private|var)\/[^\n"')]*/g, "$1<path>")
    .replace(/(https?:\/\/[^\s?"')]+)\?[^\s"')]*/g, "$1")
    .replace(/[A-Za-z0-9_-]{40,}(\.[A-Za-z0-9_-]{20,})?/g, "<…>")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 400);
}
