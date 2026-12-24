using System;

namespace Sample.Bad
{
    public class widget
    {
        public const string ProductUrl = "https://www.example.com/product";
        public Int32 Count;

        void Tally()
        {
            var n=5 ;
            Console.WriteLine(n);
        }

        public static bool IsReady(bool flag) => flag == true;
    }
}
