namespace Sample.XunitV3;

[Collection(nameof(SharedSums))]
public sealed class AdditionTests
{
    [Theory]
    [InlineData(2, 2, 4)]
    public async Task Adds_two_numbers(int left, int right, int sum) =>
        Assert.Equal(sum, await SumAsync(left, right));

    private static async Task<int> SumAsync(int left, int right) =>
        await Task.FromResult(left + right);
}
