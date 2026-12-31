package example

// ColorName has many branches on one level, which is easy to read.
func ColorName(code int) string {
	switch code {
	case 0:
		return "black"
	case 1:
		return "red"
	case 2:
		return "green"
	case 3:
		return "yellow"
	case 4:
		return "blue"
	case 5:
		return "magenta"
	case 6:
		return "cyan"
	case 7:
		return "white"
	case 8:
		return "bright black"
	case 9:
		return "bright red"
	case 10:
		return "bright green"
	case 11:
		return "bright yellow"
	case 12:
		return "bright blue"
	case 13:
		return "bright magenta"
	case 14:
		return "bright cyan"
	case 15:
		return "bright white"
	default:
		return ""
	}
}
