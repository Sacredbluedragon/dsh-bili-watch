const defaultLimit = {
    search: 10,
    hot: 10,
};
export function resolveListLimit(command, accepted) {
    return accepted === undefined ? defaultLimit[command] : Number(accepted);
}
export function listLimitUsage(command) {
    return `[--limit ${defaultLimit[command]}]`;
}
export function toolLimitDescription() {
    return `command=hot/search 的结果条数（正整数，hot 默认 ${defaultLimit.hot}，search 默认 ${defaultLimit.search}）。`;
}
