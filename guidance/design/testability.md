# Testability

## Design

- Treat testability as a primary lever of code quality. An interface, abstraction or seam earns its place by making code testable, especially in legacy code (Feathers).

## Build

- Inject the clock (UTC by default), randomness and generated identifiers instead of reading them directly. Log each seed, and sort results whose order matters.
