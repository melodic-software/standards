package complexity

import (
	"io/ioutil"
)

func ReadAndCount(path string, limits []int) (int, error) {
	data, err := ioutil.ReadFile(path)
	if err != nil {
		return 0, err
	}
	count := 0
	for _, limit := range limits {
		if limit > 0 {
			for _, value := range data {
				if int(value) > limit {
					if count < limit {
						count++
					} else {
						count--
					}
				}
			}
		}
	}
	return count, nil
}

func JoinSix(a, b, c, d, e, f string) string {
	return a + b + c + d + e + f
}

type Joiner struct{}

func (Joiner) JoinSix(a, b, c, d, e, f string) string {
	return a + b + c + d + e + f
}
