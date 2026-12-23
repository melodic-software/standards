local function voyage(input)
  local names, nodes =
    {}, {
      { world = input.player, zone = input.zone, cost = 0 },
      { world = input.target, zone = input.targetZone, target = true },
    }
  if input.quiet then return nodes end
  return names, nodes
end

print(voyage({ player = "one", target = "two" }))
