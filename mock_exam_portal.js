const http = require('http');

const PORT = 3000;

const HTML_CONTENT = `<!DOCTYPE html>
<html>
<head>
  <title>Mock Exam Portal</title>
  <style>
    body { 
      font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; 
      text-align: center; 
      padding-top: 100px; 
      background-color: #0e1621; 
      color: #e5edf5;
    }
    .container {
      max-width: 600px;
      margin: 0 auto;
      background: #17212b;
      padding: 40px;
      border-radius: 10px;
      box-shadow: 0 4px 15px rgba(0,0,0,0.3);
    }
    h1 { color: #5288c1; margin-bottom: 20px; }
    p { color: #7f91a4; font-size: 16px; line-height: 1.6; }
    button { 
      padding: 15px 35px; 
      font-size: 18px; 
      cursor: pointer; 
      background-color: #2f6ea5; 
      color: white; 
      border: none; 
      border-radius: 5px;
      margin-top: 30px;
      transition: background 0.3s;
    }
    button:hover { background-color: #3b88c3; }
    #status { 
      margin-top: 30px; 
      font-weight: bold; 
      color: #4bb543; 
      display: none; 
      font-size: 18px;
    }
  </style>
</head>
<body>
  <div class="container">
    <h1>Wingspan Dry Run</h1>
    <p>This is a simulated local exam server. Click the button below to start the mock assessment and trigger the app's proctoring flow.</p>
    <button id="startBtn">Start Mock Exam</button>
    <p id="status">✓ Mock Exam Started!<br><span style="font-size: 14px; color: #7f91a4;">Proctoring has been initialized in the main process. Check main.log to verify.</span></p>
  </div>

  <script>
    document.getElementById('startBtn').addEventListener('click', () => {
      fetch('/api-gw/fe-apis/Infosys/iap-core-be/v1/attempts/start/mock-exam-101/mock-candidate-202', {
        headers: {
          'x-iap-org': 'mock-org',
          'x-iap-rootorg': 'mock-rootorg',
          'x-iap-attemptid': 'mock-attempt-303',
          'x-iap-userid': 'mock-candidate-202',
          'Authorization': 'Bearer mock-token'
        }
      }).then(() => {
        console.log('Interception triggered');
      }).catch(e => {
        console.error(e);
      });
      document.getElementById('status').style.display = 'block';
    });
  </script>
</body>
</html>
`;

const VERSION_JSON = {
  version: "3.0.1",
  userAgent: "WingSpanProctorApp/1.0.0 (Electron) Agent",
  updateUrl: "http://localhost:3000/updates"
};

const server = http.createServer((req, res) => {
  const url = req.url;
  console.log(`[HTTP Request] ${req.method} ${url}`);

  if (url.includes('/api/version')) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(VERSION_JSON));
  } else if (url.includes('/attempts/start')) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, status: 'success' }));
  } else {
    // Serve the Mock HTML for root / or any other page requested
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(HTML_CONTENT);
  }
});

server.listen(PORT, () => {
  console.log(`Mock Exam Server running at http://localhost:${PORT}`);
});
