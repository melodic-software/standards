using System.Net.Http;
using System.Reflection;

namespace Sample.Bad;

public static class AnalyzerPackages
{
    public static IReadOnlyList<DateTimeOffset> BannedClocks() =>
        [DateTime.Now, DateTime.Today, DateTime.UtcNow, DateTimeOffset.Now, DateTimeOffset.UtcNow];

    public static HttpClient BannedHttpClient() => new();

    public static Type[] BannedReflection(Assembly assembly) => assembly.GetTypes();

    public static async void UnobservedTask() => await Task.Yield();

    public static bool RedundantConditional(bool flag) => flag ? true : false;

    public static bool InvertedComparison(int left, int right) => !(left == right);

    public static bool ComplexCondition(bool a, bool b, bool c, bool d, bool e) =>
        (a && b) || (c && d) || e;

    public static int ReassignedParameter(int value)
    {
        value = 42;
        return value;
    }

    public static int TooManyParameters(int a, int b, int c, int d, int e, int f, int g, int h) =>
        a + b + c + d + e + f + g + h;

    public static int LongestSideOverComplexityLimit(int limit, int position)
    {
        int found = 0;
        for (int a = 1; a <= limit; a++)
        {
            for (int b = a; b <= limit; b++)
            {
                for (int c = b; c <= limit; c++)
                {
                    if ((a * a) + (b * b) == c * c)
                    {
                        found++;
                        if (found == position && a < b)
                        {
                            return c;
                        }
                    }
                }
            }
        }

        return 0;
    }
}
