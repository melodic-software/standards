namespace Sample.Library;

public static class Triples
{
    public static int LongestSideAtComplexityLimit(int limit, int position)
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
                        if (found == position)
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
