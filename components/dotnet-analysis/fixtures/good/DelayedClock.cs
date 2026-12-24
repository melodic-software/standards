namespace Sample.Library;

public sealed class DelayedClock(TimeProvider clock)
{
    public async Task<DateTimeOffset> NowAfterAsync(TimeSpan delay, CancellationToken cancellationToken)
    {
        await Task.Delay(delay, clock, cancellationToken);
        return clock.GetUtcNow();
    }
}
