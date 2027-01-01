#Requires -Version 7.0
[CmdletBinding()]
param(
    [ValidatePattern('^[a-zA-Z0-9-]+$')]
    [string]$HubName = 'airq-hub-vhxpgmr5we662',
    [ValidatePattern('^[a-zA-Z0-9_-]+$')]
    [string]$DeviceId = 'airq-sensor-02',
    [switch]$Register
)

$ErrorActionPreference = 'Stop'
$accessToken = az account get-access-token --resource 'https://iothubs.azure.net' --query accessToken --output tsv
if ($LASTEXITCODE -ne 0 -or -not $accessToken) {
    throw 'An Azure CLI session with access to the IoT Hub registry is required.'
}
$request = @{
    Uri = "https://$HubName.azure-devices.net/devices/${DeviceId}?api-version=2021-04-12"
    Authentication = 'Bearer'
    Token = ConvertTo-SecureString -String $accessToken -AsPlainText -Force
    SkipHttpErrorCheck = $true
    TimeoutSec = 20
}
Remove-Variable accessToken
$result = Invoke-WebRequest @request
if ($result.StatusCode -eq 404) {
    if (-not $Register) {
        Write-Output "$DeviceId is not registered. Run again with -Register to create it."
        return
    }
    $body = @{
        deviceId = $DeviceId
        status = 'enabled'
        authentication = @{ type = 'sas' }
    } | ConvertTo-Json -Compress
    $result = Invoke-WebRequest @request -Method Put -ContentType 'application/json' `
        -Headers @{'If-None-Match' = '*'} -Body $body
    if ($result.StatusCode -notin 200, 201, 409, 412) {
        throw "IoT Hub registration returned HTTP $($result.StatusCode); verify the live identity before retrying."
    }
    $result = Invoke-WebRequest @request
}
if ($result.StatusCode -ne 200) {
    throw "IoT Hub identity lookup returned HTTP $($result.StatusCode). No credentials were printed."
}
$identity = $result.Content | ConvertFrom-Json
if ($identity.deviceId -cne $DeviceId -or $identity.status -ine 'enabled' -or
    $identity.authentication.type -ine 'sas') {
    throw "Identity $DeviceId is not the expected enabled symmetric-key identity. It was not updated."
}
Write-Output "$DeviceId is registered and enabled. Existing identity keys were not rotated."
