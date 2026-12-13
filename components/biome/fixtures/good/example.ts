export function greet(name: string): string {
  return `Hello, ${name}`;
}

export async function delay(ms: number): Promise<void> {
  await new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
}

export type SwitchState = "enabled" | "disabled";

export function describeSwitch(state: SwitchState): string {
  switch (state) {
    case "enabled":
      return "Enabled";
    case "disabled":
      return "Disabled";
  }
}
