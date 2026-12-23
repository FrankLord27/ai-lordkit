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

# Plugins: en una instalación que ya existe manda lo que tenías, encendido o apagado. Un cambio del
# kit solo vale para plugins nuevos; tu capa privada (cuarta entrada, opcional) decide salvo que
# hayas cambiado ese plugin en esta máquina después de la última actualización.
def plugins($live; $old; $new; $private):
  $new | with_entries(.key as $k | .value |= (
    if ($live | has($k)) and
       ((($old | has($k)) and $old[$k] != $live[$k]) or ($private | has($k) | not))
    then $live[$k] else . end));

if (length != 3 and length != 4) or any(.[]; type != "object") then error("settings") else
  # Los que cambiaste a mano se siguen reconociendo como tales en la próxima actualización.
  ((.[0].enabledPlugins // {}) as $live | (.[2].enabledPlugins // {}) as $new | (.[1].enabledPlugins // {})
    | with_entries(select(.key as $k | .value as $v | ($new | has($k)) and ($live | has($k)) and $live[$k] != $v))) as $manual |
  (if .[2].enabledPlugins then
     .[2].enabledPlugins = plugins(.[0].enabledPlugins // {}; .[1].enabledPlugins // {}; .[2].enabledPlugins; .[3].enabledPlugins // {})
   else . end) |
  # Migrar solo el grupo histórico exacto del kit. Conservar otros hooks.
  .[2].hooks.PreToolUse[0] as $group |
  ($group | .matcher = "Bash") as $legacy |
  ($legacy | .hooks |= .[:1]) as $single |
  (if .[1] == {} and $group != null and
      ((.[0].hooks.PreToolUse // []) | any(. == $legacy or . == $single))
   then subtract(.[0]; (.[2]
     | .hooks.PreToolUse = [$legacy, $single]
     # Diferencias de las versiones 1a6bd0e y c4a9f80.
     | .permissions.allow += ["Bash(pnpm *)","Bash(git *)","Bash(gh *)","Bash(docker compose *)","Bash(prisma *)","Bash(npx prisma *)","Bash(docker exec * psql *)"]
     | .permissions.deny += ["Read(.env.*)","Read(**/.env.*)","Bash(rm -rf /*)","Bash(pnpm config set minimumReleaseAge*)","Bash(pnpm config delete minimumReleaseAge*)"]))
   else subtract(.[0]; .[1]) end) as $user |
  {live: merge($user; .[2]), owned: (subtract(.[2]; $user) | if $manual == {} then . else .enabledPlugins += $manual end)}
end
