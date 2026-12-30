package complexity

import (
	"io/ioutil"
)

func ReadAndBranch(path string, code int) ([]byte, int) {
	data, err := ioutil.ReadFile(path)
	if err != nil {
		return nil, -1
	}
	switch code {
	case 1:
		return data, 1
	case 2:
		return data, 2
	case 3:
		return data, 3
	case 4:
		return data, 4
	case 5:
		return data, 5
	case 6:
		return data, 6
	case 7:
		return data, 7
	case 8:
		return data, 8
	case 9:
		return data, 9
	case 10:
		return data, 10
	case 11:
		return data, 11
	case 12:
		return data, 12
	case 13:
		return data, 13
	case 14:
		return data, 14
	case 15:
		return data, 15
	default:
		return data, 0
	}
}

func JoinSix(a, b, c, d, e, f string) string {
	return a + b + c + d + e + f
}

type Joiner struct{}

func (Joiner) JoinSix(a, b, c, d, e, f string) string {
	return a + b + c + d + e + f
}
