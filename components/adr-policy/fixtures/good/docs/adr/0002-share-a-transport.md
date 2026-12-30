# Share a transport

Both clients use the same connection pool.

## Considered options

- Separate pools would leave more idle connections open.

## Consequences

The clients share the connection limit.

## Confirmation

Verified by the shared transport integration check.
