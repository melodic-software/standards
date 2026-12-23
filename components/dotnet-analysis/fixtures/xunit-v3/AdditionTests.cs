namespace Sample.XunitV3;

public sealed class AdditionTests
{
    [Theory]
    [InlineData(2, 2, 4)]
    public void Adds_two_numbers(int left, int right, int sum) => Assert.Equal(sum, left + right);
}
