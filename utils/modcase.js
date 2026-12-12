function generateCaseId(prefix) {
  const timestamp = Date.now().toString(36).toUpperCase();
  return `${prefix}-${timestamp}`;
}

module.exports = {
  generateCaseId,
};
