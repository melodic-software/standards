namespace Sample.XunitV3Bad;

public sealed class AdditionTests
{
    [Fact]
    public void Adds_two_numbers() => _ = Sum(2, 2);

    public Task Reset() => Task.CompletedTask;

    private int Sum(int left, int right) => left + right;
}
