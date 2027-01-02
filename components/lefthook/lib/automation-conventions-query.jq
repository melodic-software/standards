def is_number_or_boolean: type == "number" or type == "boolean";
def is_one_line:
  is_number_or_boolean or (type == "string" and (explode | all(. > 31 and (. < 127 or . > 159))));
def is_positive_integer: type == "number" and . > 0 and . == floor;
def is_usable($wants_list; $wants_integer):
  if $wants_integer then is_positive_integer
  elif $wants_list then type == "array" and all(is_one_line)
  else is_one_line and . != ""
  end;

1 as $absent | 2 as $malformed | 4 as $unusable | 5 as $misplaced
| . as $documents
| $queries | split(" ")[] | split(":") as [$reader, $key_path]
| ($reader | contains("_")) as $strict
| ($reader | startswith("list")) as $wants_list
| ($reader == "get_positive_integer") as $wants_integer
| try (
    $documents
    | if $strict and (length != 1 or (.[0] | type) != "object") then error($malformed)
      elif length == 0 then error($absent)
      elif length != 1 then error($malformed)
      else .[0]
      end
    | reduce ($key_path | split("."))[] as $key (.;
        if type == "object" then
          if $wants_integer and (has($key) | not) then error($absent) else .[$key] end
        elif $wants_integer or ($strict and . != null) then error($misplaced)
        else null
        end
      )
    | if ($wants_integer or ($strict and . != null)) and (is_usable($wants_list; $wants_integer) | not) then
        error($unusable)
      elif $wants_integer then [floor | tostring]
      elif $wants_list then
        if type != "array" then error($absent)
        elif all(type == "string" or is_number_or_boolean) | not then error($malformed)
        else map(tostring | select(length > 0))
        end
      elif is_number_or_boolean or (type == "string" and length > 0) then [tostring]
      else error($absent)
      end
    | map(split("\n")[])
    | "0 \(length)", .[]
  ) catch if type == "number" then "\(.) 0" else error end
