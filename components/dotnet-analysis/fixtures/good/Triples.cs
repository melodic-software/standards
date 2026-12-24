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
                if (a == b)
                {
                    continue;
                }

                if (a > limit)
                {
                    break;
                }

                if (b > limit)
                {
                    break;
                }

                found++;
                if (found == position)
                {
                    return b;
                }
            }
        }

        return 0;
    }
}
