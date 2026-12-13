export function checkActive(isActive: boolean, isExpired: boolean): string {
  if (isExpired) {
    return "expired";
  }
  return isActive ? "active" : "inactive";
}
