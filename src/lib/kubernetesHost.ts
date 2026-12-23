/** The computer `kubectl` runs on: the access to the cluster in ~/.kube, and a few manifests to begin with. */
import { createDockerHost } from "./dockerHost";
import { encode64 } from "./k8s/defaults";
import { ROOT_CA } from "./k8s/kubelet/volumes";
import { HOME, newDirectory, newFile, VirtualFileSystem } from "./vfs";

export const KUBERNETES_HOSTNAME = "k8s-playground";
export const MANIFESTS = `${HOME}/manifests`;
export const KUBECONFIG = `${HOME}/.kube/config`;

const CONFIG = `apiVersion: v1
clusters:
- cluster:
    certificate-authority-data: ${encode64(ROOT_CA)}
    server: https://127.0.0.1:36443
  name: kind-kind
contexts:
- context:
    cluster: kind-kind
    user: kind-kind
  name: kind-kind
current-context: kind-kind
kind: Config
preferences: {}
users:
- name: kind-kind
  user:
    client-certificate-data: ${encode64("the certificate of a simulated user\n")}
    client-key-data: ${encode64("this playground needs no key\n")}
`;

/** What `kind create cluster --config` was given: as its guide for ingress says, and one more port. */
const KIND = `# How this cluster was made: kind create cluster --config kind.yaml
kind: Cluster
apiVersion: kind.x-k8s.io/v1alpha4
nodes:
- role: control-plane
  labels:
    ingress-ready: "true"
  # Ports of the node that are ports of this computer too.
  extraPortMappings:
  - containerPort: 80        # ingress: curl localhost
    hostPort: 80
  - containerPort: 443
    hostPort: 443
  - containerPort: 30080     # a service with nodePort: 30080
    hostPort: 30080
`;

const FILES: Record<string, string> = {
  "pod.yaml": `apiVersion: v1
kind: Pod
metadata:
  name: hello
  labels:
    app: hello
spec:
  containers:
  - name: nginx
    image: nginx:1.25
    ports:
    - containerPort: 80
`,
  "deployment.yaml": `apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
  labels:
    app: web
spec:
  replicas: 3
  selector:
    matchLabels:
      app: web
  template:
    metadata:
      labels:
        app: web
    spec:
      containers:
      - name: nginx
        image: nginx:1.25
        ports:
        - name: http
          containerPort: 80
        readinessProbe:
          httpGet:
            path: /
            port: http
          periodSeconds: 5
        resources:
          requests:
            cpu: 50m
            memory: 32Mi
          limits:
            memory: 128Mi
`,
  "service.yaml": `apiVersion: v1
kind: Service
metadata:
  name: web
spec:
  selector:
    app: web
  ports:
  - name: http
    port: 80
    targetPort: http
`,
  "ingress.yaml": `# Requests for http://web.localhost go to the service "web".
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: web
spec:
  ingressClassName: nginx
  rules:
  - host: web.localhost
    http:
      paths:
      - path: /
        pathType: Prefix
        backend:
          service:
            name: web
            port:
              number: 80
`,
  "probes.yaml": `apiVersion: v1
kind: Pod
metadata:
  name: health
spec:
  containers:
  - name: nginx
    image: nginx:1.25
    # Is it ready to work? Until it is, no service sends it anything.
    readinessProbe:
      httpGet:
        path: /ready.html
        port: 80
      periodSeconds: 2
    # Is it still alive? If not, it is started again.
    livenessProbe:
      httpGet:
        path: /index.html
        port: 80
      periodSeconds: 1
      failureThreshold: 2
`,
  "statefulset.yaml": `# A service without an address of its own gives a name to each pod: db-0.db, db-1.db
apiVersion: v1
kind: Service
metadata:
  name: db
spec:
  clusterIP: None
  selector:
    app: db
  ports:
  - port: 6379
---
apiVersion: apps/v1
kind: StatefulSet
metadata:
  name: db
spec:
  serviceName: db
  replicas: 2
  selector:
    matchLabels:
      app: db
  template:
    metadata:
      labels:
        app: db
    spec:
      containers:
      - name: redis
        image: redis:7
        ports:
        - containerPort: 6379
        volumeMounts:
        - name: data
          mountPath: /data
  # Each pod gets a volume of its own, and finds it again when it comes back.
  volumeClaimTemplates:
  - metadata:
      name: data
    spec:
      accessModes: ["ReadWriteOnce"]
      resources:
        requests:
          storage: 1Gi
`,
  "config.yaml": `# Settings for a program, as variables and as a file.
apiVersion: v1
kind: ConfigMap
metadata:
  name: greeting
data:
  WHO: world
  message.txt: |
    This file comes from a ConfigMap.
    Change it with: kubectl edit configmap greeting
---
apiVersion: v1
kind: Pod
metadata:
  name: greeter
spec:
  containers:
  - name: main
    image: busybox:1.36
    command: ["sh", "-c", "echo Hello, $WHO; cat /etc/greeting/message.txt; sleep 3600"]
    envFrom:
    - configMapRef:
        name: greeting
    volumeMounts:
    - name: files
      mountPath: /etc/greeting
  volumes:
  - name: files
    configMap:
      name: greeting
`,
};

const BASHRC = `# ~/.bashrc: runs when a shell opens
alias k=kubectl
`;

export const createKubernetesHost = (): VirtualFileSystem => {
  const host = createDockerHost();
  host.put(`${HOME}/.kube`, newDirectory("", "drwxr-x---"));
  host.put(KUBECONFIG, newFile("", CONFIG, "user", "-rw-------"));
  host.put(`${HOME}/.bashrc`, newFile("", BASHRC));
  host.put(`${HOME}/kind.yaml`, newFile("", KIND));
  host.put(MANIFESTS, newDirectory(""));
  for (const [name, content] of Object.entries(FILES)) host.put(`${MANIFESTS}/${name}`, newFile("", content));
  host.put("/etc/hostname", newFile("", `${KUBERNETES_HOSTNAME}\n`, "root"));
  return host;
};
