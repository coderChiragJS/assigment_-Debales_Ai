export function getNestedValue(obj: any, path: string): any {
  if (!obj || !path) return undefined;
  return path.split('.').reduce((acc, part) => {
    return acc && acc[part] !== undefined ? acc[part] : undefined;
  }, obj);
}

export function evaluateCondition(
  payload: any,
  condition: { field: string; operator: string; value: any },
): boolean {
  let fieldPath = condition.field;
  // If user configured prefix like "payload.total_price", normalize it by removing "payload."
  if (fieldPath.startsWith('payload.')) {
    fieldPath = fieldPath.substring(8);
  }

  const actualValue = getNestedValue(payload, fieldPath);
  const expectedValue = condition.value;

  switch (condition.operator) {
    case 'eq':
      return actualValue === expectedValue;
    case 'gt':
      return Number(actualValue) > Number(expectedValue);
    case 'lt':
      return Number(actualValue) < Number(expectedValue);
    case 'contains':
      if (typeof actualValue === 'string') {
        return actualValue
          .toLowerCase()
          .includes(String(expectedValue).toLowerCase());
      }
      if (Array.isArray(actualValue)) {
        return actualValue.includes(expectedValue);
      }
      return false;
    case 'exists':
      return actualValue !== undefined && actualValue !== null;
    default:
      return false;
  }
}
