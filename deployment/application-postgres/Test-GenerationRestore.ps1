param([string]$RunId=([guid]::NewGuid().ToString()),[switch]$WithQuarantineImport)
$ErrorActionPreference='Stop'
if($RunId -cnotmatch '^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$'){throw 'Invalid physical run identity'}
$m4Root=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
$m4Phase=if($WithQuarantineImport){'migration-m4-f'}else{'migration-m4-e'}
$m4Evidence=[IO.Path]::GetFullPath((Join-Path $m4Root ".release-validation/$m4Phase/physical-$RunId"))
$m4EvidenceRoot=[IO.Path]::GetFullPath((Join-Path $m4Root ".release-validation/$m4Phase"))+[IO.Path]::DirectorySeparatorChar
if(-not $m4Evidence.StartsWith($m4EvidenceRoot,[StringComparison]::OrdinalIgnoreCase) -or (Test-Path -LiteralPath $m4Evidence)){throw 'Unsafe or retained evidence directory'}
$null=New-Item -ItemType Directory -Path $m4Evidence
$m4Project=if($WithQuarantineImport){'language-coach-m4-f-physical-'+$RunId.Replace('-','').Substring(0,12)}else{'language-coach-m4-e-physical-'+$RunId.Replace('-','').Substring(0,12)}
$m4Compose=@('compose','--project-name',$m4Project,'--env-file','deployment/application-postgres/.env.example')
foreach($m4File in @('compose.json','compose.community.json','compose.coordination.json','compose.intents.json','compose.resume.json','compose.recovery.json','compose.generation.json','compose.physical.json')){$m4Compose+=@('-f',"deployment/application-postgres/$m4File")}
$m4Volumes=[Collections.Generic.List[string]]::new();$m4Containers=[Collections.Generic.List[string]]::new()
$m4Started=$false
function Invoke-M4Docker([string[]]$Arguments,[string]$Log){$ErrorActionPreference='Continue';& docker --context desktop-linux @Arguments 2>&1 | Out-File -LiteralPath (Join-Path $m4Evidence $Log) -Encoding utf8;if($LASTEXITCODE -ne 0){throw "Docker operation failed: $Log"}}
function Test-M4Invalid([string]$Volume,[string]$Log){$ErrorActionPreference='Continue';& docker --context desktop-linux run --label "com.languagecoach.m4e.run=$RunId" --mount "type=volume,src=$Volume,dst=/restore,readonly" --tmpfs /var/lib/postgresql/data:rw,noexec,nosuid,size=16m postgres:17.9-bookworm pg_verifybackup /restore 2>&1|Out-File (Join-Path $m4Evidence $Log) -Encoding utf8;if($LASTEXITCODE -eq 0 -or -not(Select-String -LiteralPath (Join-Path $m4Evidence $Log) -SimpleMatch 'pg_verifybackup: error:' -Quiet)){throw 'Invalid restore was not rejected by PostgreSQL verifier'}}
function Assert-M4Container([string]$Name,[string]$Purpose){$m4Value=& docker --context desktop-linux inspect $Name --format '{{json .Config.Labels}}' | ConvertFrom-Json;if($LASTEXITCODE -ne 0 -or $m4Value.'com.languagecoach.m4e.run' -ne $RunId -or $m4Value.'com.languagecoach.m4e.purpose' -ne $Purpose){throw 'Unexpected owned physical container'}}
function New-M4Volume([string]$Purpose){$m4Name="$m4Project-$Purpose";$m4Present=& docker --context desktop-linux volume ls --format '{{.Name}}';if($m4Present -contains $m4Name){throw 'Existing volume cannot be reused'};$null=& docker --context desktop-linux volume create --label "com.languagecoach.m4e.run=$RunId" --label "com.languagecoach.m4e.purpose=$Purpose" $m4Name;if($LASTEXITCODE -ne 0){throw 'New volume creation failed'};$m4Created=& docker --context desktop-linux volume inspect $m4Name|ConvertFrom-Json;if($m4Created.Name -ne $m4Name -or $m4Created.Driver -ne 'local' -or $m4Created.Labels.'com.languagecoach.m4e.run' -ne $RunId -or $m4Created.Labels.'com.languagecoach.m4e.purpose' -ne $Purpose -or ($null -ne $m4Created.Options -and @($m4Created.Options.PSObject.Properties).Count -gt 0)){throw 'Unexpected new volume identity/options'};$m4Volumes.Add($m4Name);return $m4Name}
function Wait-M4File([string]$Name,[int]$Seconds=60){$m4Path=Join-Path $m4Evidence $Name;$m4Deadline=[DateTime]::UtcNow.AddSeconds($Seconds);while(-not(Test-Path -LiteralPath $m4Path)){if($m4Process.HasExited){throw 'Physical probe exited before barrier'};if([DateTime]::UtcNow -gt $m4Deadline){throw "Physical barrier timeout: $Name"};Start-Sleep -Milliseconds 50};$m4Data=Get-Content -LiteralPath $m4Path -Raw | ConvertFrom-Json;if($m4Data.runId -ne $RunId){throw 'Wrong physical barrier identity'};return $m4Data}
function Signal-M4File([string]$Name){@{runId=$RunId}|ConvertTo-Json|Set-Content -LiteralPath (Join-Path $m4Evidence $Name) -Encoding utf8}
function Copy-M4Volume([string]$Backup,[string]$Target,[string]$Mode,[string]$Name){
 $m4Args=@('run','--name',$Name,'--label',"com.languagecoach.m4e.run=$RunId",'--label',"com.languagecoach.m4e.purpose=copy-$Mode",'--tmpfs','/var/lib/postgresql/data:rw,noexec,nosuid,size=16m','--mount',"type=volume,src=$Backup,dst=/backup,readonly",'--mount',"type=volume,src=$Target,dst=/restore",'--mount',"type=bind,src=$m4Root/deployment/application-postgres/m4e-physical-copy.sh,dst=/harness/copy.sh,readonly",'postgres:17.9-bookworm','/bin/bash','/harness/copy.sh',$Mode,$RunId)
 if($Mode -eq 'interrupted'){$m4Args=@('run','-d')+$m4Args[1..($m4Args.Length-1)]}
 Invoke-M4Docker $m4Args "copy-$Mode-$Name.log";$m4Containers.Add($Name)
}
Push-Location $m4Root
try{
 $m4Existing=& docker --context desktop-linux ps -a --filter "label=com.docker.compose.project=$m4Project" --format '{{.Names}}';if($m4Existing){throw 'Existing physical project cannot be reused'}
 $m4ExistingVolumes=& docker --context desktop-linux volume ls --format '{{.Name}}';foreach($m4Suffix in @('_app-data','_m4b-authority-data','_m4e-witness-data')){if($m4ExistingVolumes -contains ($m4Project+$m4Suffix)){throw 'Existing source volume cannot be reused'}}
 $m4Started=$true
 Invoke-M4Docker ($m4Compose+@('up','-d','--wait','app-postgres','authority-postgres','witness-postgres')) 'source-up.log'
 foreach($m4Service in @('app-postgres','authority-postgres','witness-postgres')){
  $m4Name="$m4Project-$m4Service-1";$m4Inspect=& docker --context desktop-linux inspect $m4Name|ConvertFrom-Json;$m4Expected=if($m4Service -eq 'app-postgres'){"${m4Project}_app-data"}elseif($m4Service -eq 'authority-postgres'){"${m4Project}_m4b-authority-data"}else{"${m4Project}_m4e-witness-data"};$m4Mount=@($m4Inspect.Mounts|Where-Object{$_.Destination -eq '/var/lib/postgresql/data'});if($m4Inspect.Config.Labels.'com.docker.compose.project' -ne $m4Project -or $m4Mount.Count -ne 1 -or $m4Mount[0].Name -ne $m4Expected){throw 'Unsafe physical source storage'};$m4Inspect|ConvertTo-Json -Depth 20|Set-Content (Join-Path $m4Evidence "$m4Service-source.json") -Encoding utf8
 }
 $m4Probe="$m4Project-probe";$m4Args=@('--context','desktop-linux')+$m4Compose+@('run','--rm','--no-deps','--name',$m4Probe,'-v',"${m4Evidence}:/evidence",'tests','node','-r','/opt/m3a/node_modules/ts-node/register/transpile-only','/workspace/lingua_ai_backend/src/persistence/generation-physical.test-support.ts',$RunId)
 if($WithQuarantineImport){$m4Args+='m4f-quarantine'}
 $m4Process=Start-Process -FilePath (Get-Command docker).Source -ArgumentList $m4Args -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $m4Evidence 'probe.stdout.log') -RedirectStandardError (Join-Path $m4Evidence 'probe.stderr.log');$null=$m4Process.Handle
 $m4Ready=Wait-M4File 'backup-ready.json'
 $m4Backups=@{};foreach($m4Store in @('application','authority')){
  $m4Volume=New-M4Volume "$m4Store-backup";$m4Name="$m4Project-$m4Store-backup";$m4Database=if($m4Store -eq 'application'){$m4Ready.appName}else{$m4Ready.authorityName}
  Invoke-M4Docker @('run','--name',$m4Name,'--label',"com.languagecoach.m4e.run=$RunId",'--label','com.languagecoach.m4e.purpose=backup','--network',"${m4Project}_application",'--env-file','deployment/application-postgres/.env.example','--tmpfs','/var/lib/postgresql/data:rw,noexec,nosuid,size=16m','--mount',"type=volume,src=$m4Volume,dst=/backup",'--mount',"type=bind,src=$m4Root/deployment/application-postgres/m4e-physical-backup.sh,dst=/harness/backup.sh,readonly",'postgres:17.9-bookworm','/bin/bash','/harness/backup.sh',$m4Store,$RunId,$m4Database) "backup-$m4Store.log"
  $m4Containers.Add($m4Name);Invoke-M4Docker @('cp',"${m4Name}:/backup/snapshot/backup_manifest",(Join-Path $m4Evidence "$m4Store-backup-manifest.json")) "manifest-$m4Store.log";$m4Backups[$m4Store]=$m4Volume
 }
 Signal-M4File 'backup-done.json';$null=Wait-M4File 'advance-ready.json'
 $m4Partial=New-M4Volume 'partial-copy';$m4PartialName="$m4Project-partial-copy";Copy-M4Volume $m4Backups.application $m4Partial 'interrupted' $m4PartialName
 $m4Deadline=[DateTime]::UtcNow.AddSeconds(20);do{$m4Logs=& docker --context desktop-linux logs $m4PartialName;if($m4Logs -match 'M4E_PARTIAL_COPY_READY'){break};if([DateTime]::UtcNow -gt $m4Deadline){throw 'Missing partial-copy barrier'};Start-Sleep -Milliseconds 50}while($true)
 Assert-M4Container $m4PartialName 'copy-interrupted';Invoke-M4Docker @('kill',$m4PartialName) 'partial-kill.log'
 Test-M4Invalid $m4Partial 'partial-verification.log'
 $m4Corrupt=New-M4Volume 'corrupt-manifest';Copy-M4Volume $m4Backups.application $m4Corrupt 'corrupt-manifest' "$m4Project-corrupt-manifest"
 Test-M4Invalid $m4Corrupt 'corrupt-verification.log'
 foreach($m4Store in @('application','authority')){
  $m4Target=New-M4Volume "$m4Store-restored";Copy-M4Volume $m4Backups[$m4Store] $m4Target 'complete' "$m4Project-$m4Store-copy"
  $m4Name="$m4Project-restored-$m4Store";$m4Alias=if($m4Store -eq 'application'){'restored-app'}else{'restored-authority'}
  Invoke-M4Docker @('run','-d','--name',$m4Name,'--label',"com.languagecoach.m4e.run=$RunId",'--label',"com.languagecoach.m4e.purpose=restored-$m4Store",'--network',"${m4Project}_application",'--network-alias',$m4Alias,'--mount',"type=volume,src=$m4Target,dst=/var/lib/postgresql/data",'--mount',"type=bind,src=$m4Root/deployment/application-postgres/m4e-physical-hba.conf,dst=/fixture/hba.conf,readonly",'postgres:17.9-bookworm','postgres','-c','hba_file=/fixture/hba.conf','-c','max_connections=40','-c','shared_buffers=64MB','-c','fsync=on','-c','full_page_writes=on','-c','synchronous_commit=on') "boot-$m4Store.log";$m4Containers.Add($m4Name)
 }
 Signal-M4File 'restore-done.json';$null=Wait-M4File 'restart-ready.json' 90
 $m4Restore="$m4Project-restored-application";Assert-M4Container $m4Restore 'restored-application';Invoke-M4Docker @('restart','--timeout','3',$m4Restore) 'restore-restart.log'
 $m4Deadline=[DateTime]::UtcNow.AddSeconds(30);do{$null=& docker --context desktop-linux exec $m4Restore pg_isready -U lc_app_bootstrap -d $m4Ready.appName;if($LASTEXITCODE -eq 0){break};if([DateTime]::UtcNow -gt $m4Deadline){throw 'Restored server readiness failed'};Start-Sleep -Milliseconds 50}while($true)
 foreach($m4Service in @('authority-postgres','witness-postgres')){
  $m4Source="$m4Project-$m4Service-1";$m4SourceLabels=& docker --context desktop-linux inspect $m4Source --format '{{json .Config.Labels}}'|ConvertFrom-Json;if($m4SourceLabels.'com.docker.compose.project' -ne $m4Project){throw 'Wrong independent restart target'}
  Invoke-M4Docker @('restart','--timeout','3',$m4Source) "restart-$m4Service.log"
  $m4User=if($m4Service -eq 'authority-postgres'){'lc_m4b_authority_bootstrap'}else{'lc_m4e_witness_bootstrap'};$m4Database=if($m4Service -eq 'authority-postgres'){$m4Ready.authorityName}else{$m4Ready.witnessName}
  $m4Deadline=[DateTime]::UtcNow.AddSeconds(30);do{$null=& docker --context desktop-linux exec $m4Source pg_isready -U $m4User -d $m4Database;if($LASTEXITCODE -eq 0){break};if([DateTime]::UtcNow -gt $m4Deadline){throw 'Independent server readiness failed'};Start-Sleep -Milliseconds 50}while($true)
 }
 Signal-M4File 'restart-done.json'
 if($WithQuarantineImport){
  $m4Import=Wait-M4File 'import-ready.json' 90
  if($m4Import.source -ne $m4Ready.appName -or $m4Import.assessment.installAuthorized -ne $false -or $m4Import.assessment.status -ne 'BLOCKED_EXTERNAL_TRUST'){throw 'Missing completed-SEAL quarantine assessment'}
  $m4Import | ConvertTo-Json -Depth 20 | Set-Content -LiteralPath (Join-Path $m4Evidence 'import-intent.json') -Encoding utf8
  Assert-M4Container $m4Restore 'restored-application'
  Invoke-M4Docker @('cp',(Join-Path $m4Root 'deployment/application-postgres/m4f-quarantine-import.sh'),"${m4Restore}:/tmp/m4f-quarantine-import.sh") 'import-copy-helper.log'
  Invoke-M4Docker @('exec',$m4Restore,'/bin/bash','/tmp/m4f-quarantine-import.sh',$RunId,$m4Ready.appName) 'quarantine-import.log'
  Invoke-M4Docker @('cp',"${m4Restore}:/tmp/m4f-import-result.json",(Join-Path $m4Evidence 'import-transport.json')) 'import-copy-result.log'
  $m4Transport=Get-Content -LiteralPath (Join-Path $m4Evidence 'import-transport.json') -Raw | ConvertFrom-Json
  if($m4Transport.runId -ne $RunId -or $m4Transport.source -ne $m4Ready.appName -or $m4Transport.artifactPath -cnotmatch '^/tmp/m4f-import-[a-zA-Z0-9]{8}/candidate\.sql$' -or $m4Transport.producerManifestPath -ne ($m4Transport.artifactPath.Replace('candidate.sql','producer.sha256'))){throw 'Invalid quarantine artifact provenance'}
  Invoke-M4Docker @('cp',"${m4Restore}:$($m4Transport.artifactPath)",(Join-Path $m4Evidence 'native-candidate.sql')) 'import-retain-artifact.log'
  Invoke-M4Docker @('cp',"${m4Restore}:$($m4Transport.producerManifestPath)",(Join-Path $m4Evidence 'producer.sha256')) 'import-retain-manifest.log'
  if((Get-FileHash -LiteralPath (Join-Path $m4Evidence 'native-candidate.sql') -Algorithm SHA256).Hash.ToLowerInvariant() -ne $m4Transport.dumpSha256){throw 'Quarantine artifact transport mismatch'}
  $m4DuplicateLog=Join-Path $m4Evidence 'duplicate-worker.log'
  $ErrorActionPreference='Continue'
  & docker --context desktop-linux exec $m4Restore /bin/bash /tmp/m4f-quarantine-import.sh $RunId $m4Ready.appName 2>&1 | Out-File -LiteralPath $m4DuplicateLog -Encoding utf8
  $ErrorActionPreference='Stop'
  if($LASTEXITCODE -eq 0 -or -not(Select-String -LiteralPath $m4DuplicateLog -SimpleMatch 'File exists' -Quiet)){throw 'Duplicate import worker did not refuse retained ownership'}
  Copy-Item -LiteralPath (Join-Path $m4Evidence 'import-transport.json') -Destination (Join-Path $m4Evidence 'import-done.json')
 }
 $m4Result=Wait-M4File 'result.json' 90;if(-not$m4Process.WaitForExit(15000) -or $m4Process.ExitCode -ne 0 -or -not$m4Result.accepted){throw 'Physical restore acceptance failed'}
 @{runId=$RunId;project=$m4Project;accepted=$true;newVolumes=@($m4Volumes);applicationManifestSha256=(Get-FileHash -LiteralPath (Join-Path $m4Evidence 'application-backup-manifest.json') -Algorithm SHA256).Hash.ToLowerInvariant();authorityManifestSha256=(Get-FileHash -LiteralPath (Join-Path $m4Evidence 'authority-backup-manifest.json') -Algorithm SHA256).Hash.ToLowerInvariant();result=$m4Result}|ConvertTo-Json -Depth 15|Set-Content (Join-Path $m4Evidence 'host-result.json') -Encoding utf8
 Write-Output "M4E_PHYSICAL_PASS $RunId $m4Evidence"
}finally{
 $ErrorActionPreference='Continue'
 if($null -ne $m4Process -and -not$m4Process.HasExited){$null=& docker --context desktop-linux stop --timeout 3 "$m4Project-probe"}
 foreach($m4Name in $m4Containers){$m4Labels=& docker --context desktop-linux inspect $m4Name --format '{{json .Config.Labels}}' 2>$null|ConvertFrom-Json;if($m4Labels.'com.languagecoach.m4e.run' -eq $RunId){$null=& docker --context desktop-linux stop --timeout 3 $m4Name 2>$null}}
 if($m4Started){$null=& docker --context desktop-linux @m4Compose stop --timeout 5 app-postgres authority-postgres witness-postgres 2>$null}
 @($m4Volumes)|ConvertTo-Json|Set-Content (Join-Path $m4Evidence 'retained-volumes.json') -Encoding utf8
 Pop-Location
}
