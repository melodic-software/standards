package hooktiming

import "testing"

func TestAnswer(t *testing.T) {
	if Answer != "42" {
		t.Fatal("the answer is wrong")
	}
}
