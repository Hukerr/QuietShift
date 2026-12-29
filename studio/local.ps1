# Create a loopback-only server identity in memory. No OS certificate store changes.
$ErrorActionPreference = 'Stop'
$certType = [System.Security.Cryptography.X509Certificates.CertificateRequest]
$rsa = [System.Security.Cryptography.RSACng]::new(2048)
try {
  $req = $certType::new('CN=QuietShift Studio Local', $rsa, [System.Security.Cryptography.HashAlgorithmName]::SHA256, [System.Security.Cryptography.RSASignaturePadding]::Pkcs1)
  $san = [System.Security.Cryptography.X509Certificates.SubjectAlternativeNameBuilder]::new()
  $san.AddIpAddress([System.Net.IPAddress]::Loopback)
  $req.CertificateExtensions.Add($san.Build())
  $cert = $req.CreateSelfSigned([DateTimeOffset]::UtcNow.AddMinutes(-5), [DateTimeOffset]::UtcNow.AddDays(60))
  try {
    [Convert]::ToBase64String($cert.Export([System.Security.Cryptography.X509Certificates.X509ContentType]::Pfx, $env:QS_TLS_PASSWORD))
    [Convert]::ToBase64String($cert.RawData)
  } finally { $cert.Dispose() }
} finally { $rsa.Dispose() }
