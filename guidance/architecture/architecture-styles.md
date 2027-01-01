# Architecture styles

## Design

- When shaping a system, always weigh event-driven architecture, a message bus, the monolith, and layered and clean architecture among the core candidates.
- Prefer vertical (feature) slice architecture where it fits, organizing by feature rather than technical layer. Use it alongside SOLID and coupling and cohesion as a lens to check each design item.
- Prefer hexagonal architecture. Put every external service, tracker, chat tool and even file format behind a port as an adapter, so the dependency is inverted and replaceable. Work natively by default and hardcode no external tool.
- Use a microkernel (plug-in) architecture where features must vary independently of the core. The core owns the extension points, their contracts and the plug-in registry; plug-ins depend only on those contracts, never on each other. An extension point without a named variation is [speculative generality](https://github.com/melodic-software/standards/blob/main/standards/engineering/architecture-and-design.md#open-for-extension-closed-for-modification).
- Make the top-level structure show what the system does (Screaming Architecture).

## Build

- Detect a project's architecture style before generating structure for it, because the style changes how feature folders are laid out.
