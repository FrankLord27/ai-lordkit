# Los arrays contienen permisos y hooks. Los escalares que el usuario
# cambió después de instalar no se eliminan al desinstalar.
def subtract($base; $remove):
  reduce ($remove | keys_unsorted[]) as $k ($base;
    .[$k] as $a | $remove[$k] as $b |
    if $a == $b then del(.[$k])
    elif ($a|type) == "object" and ($b|type) == "object" then
      .[$k] = subtract($a; $b) | if .[$k] == {} then del(.[$k]) else . end
    elif ($a|type) == "array" and ($b|type) == "array" then
      .[$k] = ($a - $b) | if .[$k] == [] then del(.[$k]) else . end
    else . end);

def merge($base; $add):
  reduce ($add | keys_unsorted[]) as $k ($base;
    .[$k] as $a | $add[$k] as $b |
    .[$k] = (
      if ($a|type) == "object" and ($b|type) == "object" then merge($a; $b)
      elif ($a|type) == "array" and ($b|type) == "array" then $a + ($b - $a)
      else $b end));

if length != 3 or any(.[]; type != "object") then error("settings") else
  # Migrar solo el grupo histórico exacto del kit. Conservar otros hooks.
  .[2].hooks.PreToolUse[0] as $group |
  ($group | .matcher = "Bash") as $legacy |
  (if .[1] == {} and $group != null and
      ((.[0].hooks.PreToolUse // []) | index($legacy)) != null
   then subtract(.[0]; (.[2] | .hooks.PreToolUse[0] = $legacy | del(.permissions.ask, .permissions.deny)))
        | .permissions.deny = ((.permissions.deny // []) - ["Read(.env.*)", "Read(**/.env.*)"])
   else subtract(.[0]; .[1]) end) as $user |
  {live: merge($user; .[2]), owned: subtract(.[2]; $user)}
end
