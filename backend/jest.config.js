function resolveMaxWorkers(value) {
    if (value === undefined || value === null || String(value).trim() === '') return 4;
    const trimmed = String(value).trim();
    if (/^\d+$/.test(trimmed)) return Number.parseInt(trimmed, 10);
    return trimmed;
}

module.exports = {
    testEnvironment: 'node',
    testMatch: ['**/tests/**/*.test.js'],
    resetModules: true,
    testTimeout: 15000,
    forceExit: true,
    maxWorkers: resolveMaxWorkers(process.env.JEST_MAX_WORKERS),
};
