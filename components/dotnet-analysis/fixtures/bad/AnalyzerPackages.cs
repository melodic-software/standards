namespace Sample.Bad;

public static class AnalyzerPackages
{
    public static DateTime BannedClock() => DateTime.UtcNow;

    public static async void UnobservedTask() => await Task.Yield();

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
