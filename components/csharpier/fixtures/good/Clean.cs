namespace Sample.Formatting;

public sealed class Greeter
{
    public static string Greet(string name)
    {
        if (string.IsNullOrWhiteSpace(name))
        {
            return "Hello, world";
        }

        return $"Hello, {name}";
    }
}
