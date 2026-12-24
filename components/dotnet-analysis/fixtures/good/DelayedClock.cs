namespace Sample.Library;

public sealed class DelayedClock(TimeProvider clock)
{
    public DateTime LocalNow => clock.GetLocalNow().DateTime;

    public DateTime Today => clock.GetLocalNow().Date;

    public DateTime UtcNow => clock.GetUtcNow().UtcDateTime;

    public async Task<DateTimeOffset> NowAfterAsync(TimeSpan delay, CancellationToken cancellationToken)
    {
        await Task.Delay(delay, clock, cancellationToken);
        return clock.GetUtcNow();
    }
}
