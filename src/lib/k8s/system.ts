/** What a new cluster has: its node, the programs that make it work, and their images. */
import { sleep } from "@/commands/docker/runtime";
import { DockerEngine } from "@/lib/DockerEngine";
import { createKubernetesHost } from "@/lib/kubernetesHost";
import { parseManifest } from "@/lib/yaml";
import { create } from "./api";
import { Cluster, ClusterData } from "./Cluster";
import { CONTROLLERS } from "./controllers";
import { applyDefaults } from "./defaults";
import { holdContainers, wakeContainers } from "./kubelet";
import { INGRESS_IMAGE, INGRESS_OBJECTS, ingressServers } from "./ingress";
import { NodeEngine } from "./NodeEngine";
import { RBAC_OBJECTS } from "./rbac";
import type { Condition, KObject, Node, Pod } from "./types";
import { stamp } from "./util";

export const VERSION = "v1.31.0";
export const NODE = "kind-control-plane";
export const NODE_IP = "172.18.0.2";
/** Where the programs of the cluster are, and not those of whoever uses it. */
export const SYSTEM_NAMESPACES = ["kube-system", "local-path-storage", "ingress-nginx"];
/** How long ago the cluster was made. */
const AGE = 26 * 3_600_000;

interface SystemImage {
  size: string;
  command: string[];
  port?: number;
  /** What it says when it starts. */
  log(pod: Pod): string[];
  /** What it does besides being there, port by port. */
  serves?: typeof ingressServers;
}

const klog = (at: string, text: string, level = "I") => {
  const d = new Date();
  const two = (n: number) => String(n).padStart(2, "0");
  return `${level}${two(d.getUTCMonth() + 1)}${two(d.getUTCDate())} ${d.toISOString().slice(11, 23)}000       1 ${at}] ${text}`;
};

/** Programs of the cluster. They have no shell, as the real ones. */
export const SYSTEM_IMAGES: Record<string, SystemImage> = {
  "registry.k8s.io/etcd:3.5.15-0": { size: "148MB", command: ["/usr/local/bin/etcd"], port: 2379, log: () => [`{"level":"info","ts":"${new Date().toISOString()}","caller":"embed/etcd.go:128","msg":"configuring peer listeners","listen-peer-urls":["https://${NODE_IP}:2380"]}`, `{"level":"info","ts":"${new Date().toISOString()}","caller":"embed/serve.go:187","msg":"serving client traffic securely","traffic":"grpc+http","address":"127.0.0.1:2379"}`] },
  "registry.k8s.io/kube-apiserver:v1.31.0": { size: "94.2MB", command: ["/usr/local/bin/kube-apiserver"], port: 6443, log: () => [klog("server.go:142", `Version: ${VERSION}`), klog("secure_serving.go:213", "Serving securely on [::]:6443"), klog("cache.go:39", "Caches are synced for APIServiceRegistrationController controller"), klog("controller.go:615", "quota admission added evaluator for: deployments.apps")] },
  "registry.k8s.io/kube-controller-manager:v1.31.0": { size: "88.4MB", command: ["/usr/local/bin/kube-controller-manager"], port: 10257, log: () => [klog("controllermanager.go:197", `"Starting" version="${VERSION}"`), klog("leaderelection.go:254", "attempting to acquire leader lease kube-system/kube-controller-manager..."), klog("leaderelection.go:268", "successfully acquired lease kube-system/kube-controller-manager"), klog("shared_informer.go:320", "Caches are synced for deployment")] },
  "registry.k8s.io/kube-scheduler:v1.31.0": { size: "67.4MB", command: ["/usr/local/bin/kube-scheduler"], port: 10259, log: () => [klog("server.go:167", `"Starting Kubernetes Scheduler" version="${VERSION}"`), klog("secure_serving.go:213", "Serving securely on 127.0.0.1:10259"), klog("leaderelection.go:268", "successfully acquired lease kube-system/kube-scheduler")] },
  "registry.k8s.io/kube-proxy:v1.31.0": { size: "91.4MB", command: ["/usr/local/bin/kube-proxy"], port: 10256, log: () => [klog("server_linux.go:66", '"Using iptables proxy"'), klog("server.go:677", `"Successfully retrieved node IP(s)" IPs=["${NODE_IP}"]`), klog("config.go:197", '"Starting service config controller"'), klog("shared_informer.go:320", "Caches are synced for service config")] },
  "registry.k8s.io/coredns/coredns:v1.11.1": { size: "59.8MB", command: ["/coredns"], port: 53, log: () => [".:53", "[INFO] plugin/reload: Running configuration SHA512 = 591cf328cccc12bc490481273e738df59329c62c0b729d94e8b61db9961c2fa5f046dd37f1cf888b953814040d180f52594972691cd6ff41be96639138a43908", "CoreDNS-1.11.1", "linux/amd64, go1.20.7, ae2bbc2"] },
  "docker.io/kindest/kindnetd:v20240813-c6f155d6": { size: "68.4MB", command: ["/bin/kindnetd"], log: () => [klog("main.go:109", "connected to apiserver: https://kind-control-plane:6443"), klog("main.go:139", `hostIP = ${NODE_IP}\npodIP = ${NODE_IP}`), klog("main.go:299", `Handling node with IPs: map[${NODE_IP}:{}]`), klog("main.go:301", "handling current node")] },
  "docker.io/kindest/local-path-provisioner:v20240813-c6f155d6": { size: "45.1MB", command: ["/local-path-provisioner"], log: () => [klog("controller.go:824", "Starting provisioner controller rancher.io/local-path_local-path-provisioner!"), klog("controller.go:873", "Started provisioner controller rancher.io/local-path_local-path-provisioner!")] },
  [INGRESS_IMAGE]: {
    size: "287MB", command: ["/nginx-ingress-controller"], port: 10254, serves: ingressServers,
    log: (pod) => ["-------------------------------------------------------------------------------\nNGINX Ingress controller\n  Release:       v1.11.1\n  Build:         7c44f992012555ff7f4e47c08d7c542ca9b4b1f7\n  Repository:    https://github.com/kubernetes/ingress-nginx\n  nginx version: nginx/1.25.5\n\n-------------------------------------------------------------------------------\n", klog("main.go:205", '"Creating API client" host="https://10.96.0.1:443"'), klog("main.go:248", `"Running in Kubernetes cluster" major="1" minor="31" git="${VERSION}" state="clean"`), klog("nginx.go:271", '"Starting NGINX Ingress controller"'), klog("controller.go:193", '"Configuration changes detected, backend reload required"'), klog("event.go:377", `Event(v1.ObjectReference{Kind:"Pod", Namespace:"ingress-nginx", Name:"${pod.metadata.name}"}): type: 'Normal' reason: 'RELOAD' NGINX reload triggered due to a change in configuration`)],
  },
  "registry.k8s.io/metrics-server/metrics-server:v0.7.2": { size: "67.1MB", command: ["/metrics-server"], port: 10250, log: () => [klog("serving.go:374", "Generated self-signed cert (/tmp/apiserver.crt, /tmp/apiserver.key)"), klog("secure_serving.go:213", "Serving securely on [::]:10250")] },
};

const START = `
apiVersion: v1
kind: Node
metadata:
  name: ${NODE}
  labels: { beta.kubernetes.io/arch: amd64, beta.kubernetes.io/os: linux, kubernetes.io/arch: amd64, kubernetes.io/hostname: ${NODE}, kubernetes.io/os: linux, ingress-ready: "true", node-role.kubernetes.io/control-plane: "" }
  annotations:
    kubeadm.alpha.kubernetes.io/cri-socket: unix:///run/containerd/containerd.sock
    node.alpha.kubernetes.io/ttl: "0"
    volumes.kubernetes.io/controller-managed-attach-detach: "true"
spec: { podCIDR: 10.244.0.0/24, podCIDRs: [10.244.0.0/24], providerID: "kind://docker/kind/${NODE}" }
status:
  addresses: [{ address: ${NODE_IP}, type: InternalIP }, { address: ${NODE}, type: Hostname }]
  allocatable: &has { cpu: "4", ephemeral-storage: 61202244Ki, hugepages-2Mi: "0", memory: 8000000Ki, pods: "110" }
  capacity: *has
  nodeInfo: { architecture: amd64, bootID: 0a6cf2b1-4f0e-4a8b-8f0e-5f3a7a9b3c11, containerRuntimeVersion: "containerd://1.7.18", kernelVersion: 6.8.0-45-generic, kubeProxyVersion: "", kubeletVersion: ${VERSION}, machineID: 5e1c6a0ea3b84f2ab8c7f9dd0c2a4e6b, operatingSystem: linux, osImage: Debian GNU/Linux 12 (bookworm), systemUUID: 7b1f2f0a-3f6e-4a51-9b0c-2f1f6f0c8d2e }
`;

const OBJECTS = `
{ apiVersion: v1, kind: Namespace, metadata: { name: default } }
---
{ apiVersion: v1, kind: Namespace, metadata: { name: kube-system } }
---
{ apiVersion: v1, kind: Namespace, metadata: { name: kube-public } }
---
{ apiVersion: v1, kind: Namespace, metadata: { name: kube-node-lease } }
---
{ apiVersion: v1, kind: Namespace, metadata: { name: local-path-storage } }
---
{ apiVersion: scheduling.k8s.io/v1, kind: PriorityClass, metadata: { name: system-cluster-critical }, value: 2000000000, description: Used for system critical pods that must run in the cluster, but can be moved to another node if necessary. }
---
{ apiVersion: scheduling.k8s.io/v1, kind: PriorityClass, metadata: { name: system-node-critical }, value: 2000001000, description: Used for system critical pods that must not be moved from their current node. }
---
{ apiVersion: v1, kind: Endpoints, metadata: { name: kubernetes, labels: { endpointslice.kubernetes.io/skip-mirror: "true" } }, subsets: [{ addresses: [{ ip: ${NODE_IP} }], ports: [{ name: https, port: 6443, protocol: TCP }] }] }
---
apiVersion: v1
kind: Service
metadata: { name: kube-dns, namespace: kube-system, labels: { k8s-app: kube-dns, kubernetes.io/cluster-service: "true", kubernetes.io/name: CoreDNS }, annotations: { prometheus.io/port: "9153", prometheus.io/scrape: "true" } }
spec: { clusterIP: 10.96.0.10, selector: { k8s-app: kube-dns }, ports: [{ name: dns, port: 53, protocol: UDP }, { name: dns-tcp, port: 53 }, { name: metrics, port: 9153 }] }
---
{ apiVersion: v1, kind: ServiceAccount, metadata: { name: coredns, namespace: kube-system } }
---
{ apiVersion: v1, kind: ServiceAccount, metadata: { name: kube-proxy, namespace: kube-system } }
---
{ apiVersion: v1, kind: ServiceAccount, metadata: { name: kindnet, namespace: kube-system } }
---
{ apiVersion: v1, kind: ServiceAccount, metadata: { name: metrics-server, namespace: kube-system } }
---
{ apiVersion: v1, kind: ServiceAccount, metadata: { name: local-path-provisioner-service-account, namespace: local-path-storage } }
---
apiVersion: v1
kind: ConfigMap
metadata: { name: coredns, namespace: kube-system }
data:
  Corefile: |
    .:53 {
        errors
        health {
           lameduck 5s
        }
        ready
        kubernetes cluster.local in-addr.arpa ip6.arpa {
           pods insecure
           fallthrough in-addr.arpa ip6.arpa
           ttl 30
        }
        prometheus :9153
        forward . /etc/resolv.conf {
           max_concurrent 1000
        }
        cache 30
        loop
        reload
        loadbalance
    }
---
{ apiVersion: v1, kind: ConfigMap, metadata: { name: kube-proxy, namespace: kube-system, labels: { app: kube-proxy } }, data: { config.conf: "apiVersion: kubeproxy.config.k8s.io/v1alpha1\\nkind: KubeProxyConfiguration\\nmode: iptables\\nclusterCIDR: 10.244.0.0/16\\n" } }
---
{ apiVersion: v1, kind: ConfigMap, metadata: { name: local-path-config, namespace: local-path-storage }, data: { config.json: "{\\n  \\"nodePathMap\\": [{ \\"node\\": \\"DEFAULT_PATH_FOR_NON_LISTED_NODES\\", \\"paths\\": [\\"/var/local-path-provisioner\\"] }]\\n}\\n" } }
---
{ apiVersion: storage.k8s.io/v1, kind: StorageClass, metadata: { name: standard, annotations: { storageclass.kubernetes.io/is-default-class: "true" } }, provisioner: rancher.io/local-path, reclaimPolicy: Delete, volumeBindingMode: WaitForFirstConsumer }
---
apiVersion: apps/v1
kind: Deployment
metadata: { name: coredns, namespace: kube-system, labels: { k8s-app: kube-dns } }
spec:
  replicas: 2
  selector: { matchLabels: { k8s-app: kube-dns } }
  strategy: { rollingUpdate: { maxUnavailable: 1 } }
  template:
    metadata: { labels: { k8s-app: kube-dns } }
    spec:
      priorityClassName: system-cluster-critical
      serviceAccountName: coredns
      nodeSelector: { kubernetes.io/os: linux }
      tolerations: [{ key: CriticalAddonsOnly, operator: Exists }, { effect: NoSchedule, key: node-role.kubernetes.io/control-plane }]
      dnsPolicy: Default
      containers:
        - name: coredns
          image: registry.k8s.io/coredns/coredns:v1.11.1
          args: [-conf, /etc/coredns/Corefile]
          ports: [{ containerPort: 53, name: dns, protocol: UDP }, { containerPort: 53, name: dns-tcp }, { containerPort: 9153, name: metrics }]
          livenessProbe: { failureThreshold: 5, httpGet: { path: /health, port: 8080 }, initialDelaySeconds: 60, timeoutSeconds: 5 }
          readinessProbe: { httpGet: { path: /ready, port: 8181 } }
          resources: { limits: { memory: 170Mi }, requests: { cpu: 100m, memory: 70Mi } }
          volumeMounts: [{ mountPath: /etc/coredns, name: config-volume, readOnly: true }]
      volumes: [{ name: config-volume, configMap: { name: coredns, items: [{ key: Corefile, path: Corefile }] } }]
---
apiVersion: apps/v1
kind: DaemonSet
metadata: { name: kindnet, namespace: kube-system, labels: { app: kindnet, k8s-app: kindnet, tier: node } }
spec:
  selector: { matchLabels: { app: kindnet } }
  template:
    metadata: { labels: { app: kindnet, k8s-app: kindnet, tier: node } }
    spec:
      hostNetwork: true
      nodeSelector: { kubernetes.io/os: linux }
      serviceAccountName: kindnet
      tolerations: [{ operator: Exists }]
      containers:
        - name: kindnet-cni
          image: docker.io/kindest/kindnetd:v20240813-c6f155d6
          env: [{ name: HOST_IP, valueFrom: { fieldRef: { fieldPath: status.hostIP } } }, { name: POD_IP, valueFrom: { fieldRef: { fieldPath: status.podIP } } }, { name: POD_SUBNET, value: 10.244.0.0/16 }]
          resources: { limits: { cpu: 100m, memory: 50Mi }, requests: { cpu: 100m, memory: 50Mi } }
---
apiVersion: apps/v1
kind: DaemonSet
metadata: { name: kube-proxy, namespace: kube-system, labels: { k8s-app: kube-proxy } }
spec:
  selector: { matchLabels: { k8s-app: kube-proxy } }
  template:
    metadata: { labels: { k8s-app: kube-proxy } }
    spec:
      hostNetwork: true
      nodeSelector: { kubernetes.io/os: linux }
      priorityClassName: system-node-critical
      serviceAccountName: kube-proxy
      tolerations: [{ operator: Exists }]
      containers:
        - name: kube-proxy
          image: registry.k8s.io/kube-proxy:v1.31.0
          command: [/usr/local/bin/kube-proxy, --config=/var/lib/kube-proxy/config.conf, --hostname-override=$(NODE_NAME)]
          env: [{ name: NODE_NAME, valueFrom: { fieldRef: { fieldPath: spec.nodeName } } }]
          volumeMounts: [{ mountPath: /var/lib/kube-proxy, name: kube-proxy }]
      volumes: [{ name: kube-proxy, configMap: { name: kube-proxy } }]
---
apiVersion: apps/v1
kind: Deployment
metadata: { name: metrics-server, namespace: kube-system, labels: { k8s-app: metrics-server } }
spec:
  selector: { matchLabels: { k8s-app: metrics-server } }
  template:
    metadata: { labels: { k8s-app: metrics-server } }
    spec:
      priorityClassName: system-cluster-critical
      serviceAccountName: metrics-server
      nodeSelector: { kubernetes.io/os: linux }
      containers:
        - name: metrics-server
          image: registry.k8s.io/metrics-server/metrics-server:v0.7.2
          args: [--cert-dir=/tmp, --secure-port=10250, "--kubelet-preferred-address-types=InternalIP,ExternalIP,Hostname", --kubelet-use-node-status-port, --metric-resolution=15s, --kubelet-insecure-tls]
          ports: [{ containerPort: 10250, name: https }]
          readinessProbe: { httpGet: { path: /readyz, port: https, scheme: HTTPS }, initialDelaySeconds: 20 }
          resources: { requests: { cpu: 100m, memory: 200Mi } }
          volumeMounts: [{ mountPath: /tmp, name: tmp-dir }]
      volumes: [{ name: tmp-dir, emptyDir: {} }]
---
{ apiVersion: v1, kind: Service, metadata: { name: metrics-server, namespace: kube-system, labels: { k8s-app: metrics-server } }, spec: { selector: { k8s-app: metrics-server }, ports: [{ name: https, port: 443, targetPort: https }] } }
---
apiVersion: apps/v1
kind: Deployment
metadata: { name: local-path-provisioner, namespace: local-path-storage }
spec:
  selector: { matchLabels: { app: local-path-provisioner } }
  template:
    metadata: { labels: { app: local-path-provisioner } }
    spec:
      serviceAccountName: local-path-provisioner-service-account
      nodeSelector: { kubernetes.io/os: linux }
      tolerations: [{ effect: NoSchedule, key: node-role.kubernetes.io/control-plane, operator: Equal }]
      containers:
        - name: local-path-provisioner
          image: docker.io/kindest/local-path-provisioner:v20240813-c6f155d6
          command: [/local-path-provisioner, --debug, start, --helper-image, "docker.io/kindest/local-path-helper:v20230510-486859a6", --config, /etc/config/config.json]
          env: [{ name: POD_NAMESPACE, valueFrom: { fieldRef: { fieldPath: metadata.namespace } } }]
          volumeMounts: [{ mountPath: /etc/config/, name: config-volume }]
      volumes: [{ name: config-volume, configMap: { name: local-path-config } }]
`;

/** The programs the kubelet starts by itself, from /etc/kubernetes/manifests. */
const CONTROL_PLANE: [name: string, image: string, cpu: string, memory: string | null, port: number, flags: string[]][] = [
  ["etcd", "etcd:3.5.15-0", "100m", "100Mi", 2381, [`--advertise-client-urls=https://${NODE_IP}:2379`, "--client-cert-auth=true", "--data-dir=/var/lib/etcd", `--listen-client-urls=https://127.0.0.1:2379,https://${NODE_IP}:2379`, `--name=${NODE}`]],
  ["kube-apiserver", `kube-apiserver:${VERSION}`, "250m", null, 6443, [`--advertise-address=${NODE_IP}`, "--allow-privileged=true", "--authorization-mode=Node,RBAC", "--enable-admission-plugins=NodeRestriction", "--etcd-servers=https://127.0.0.1:2379", "--secure-port=6443", "--service-cluster-ip-range=10.96.0.0/16"]],
  ["kube-controller-manager", `kube-controller-manager:${VERSION}`, "200m", null, 10257, ["--allocate-node-cidrs=true", "--bind-address=127.0.0.1", "--cluster-cidr=10.244.0.0/16", "--controllers=*,bootstrapsigner,tokencleaner", "--leader-elect=true", "--service-cluster-ip-range=10.96.0.0/16"]],
  ["kube-scheduler", `kube-scheduler:${VERSION}`, "100m", null, 10259, ["--bind-address=127.0.0.1", "--kubeconfig=/etc/kubernetes/scheduler.conf", "--leader-elect=true"]],
];

export const staticPods = (node: KObject): Pod[] =>
  CONTROL_PLANE.map(([name, image, cpu, memory, port, flags]) => {
    const pod: Pod = {
      apiVersion: "v1", kind: "Pod",
      metadata: { name: `${name}-${node.metadata.name}`, namespace: "kube-system", labels: { component: name, tier: "control-plane" }, annotations: { "kubernetes.io/config.source": "file" }, ownerReferences: [{ apiVersion: "v1", controller: true, kind: "Node", name: node.metadata.name, uid: node.metadata.uid! }] },
      spec: {
        containers: [{ name, image: `registry.k8s.io/${image}`, command: [`/usr/local/bin/${name}`, ...flags], resources: { requests: { cpu, ...(memory ? { memory } : {}) } }, livenessProbe: { failureThreshold: 8, httpGet: { host: name === "etcd" || name === "kube-apiserver" ? undefined : "127.0.0.1", path: "/livez", port, scheme: name === "etcd" ? "HTTP" : "HTTPS" }, initialDelaySeconds: 10, timeoutSeconds: 15 } }],
        hostNetwork: true, nodeName: node.metadata.name, priority: 2_000_001_000, priorityClassName: "system-node-critical", tolerations: [{ effect: "NoExecute", operator: "Exists" }],
      },
    };
    const whole = JSON.parse(JSON.stringify(pod)) as Pod;
    applyDefaults(whole);
    return whole;
  });

const nodeConditions = (at: string): Condition[] =>
  ([
    ["MemoryPressure", "False", "KubeletHasSufficientMemory", "kubelet has sufficient memory available"],
    ["DiskPressure", "False", "KubeletHasNoDiskPressure", "kubelet has no disk pressure"],
    ["PIDPressure", "False", "KubeletHasSufficientPID", "kubelet has sufficient PID available"],
    ["Ready", "True", "KubeletReady", "kubelet is posting ready status"],
  ] as const).map(([type, status, reason, message]) => ({ lastTransitionTime: at, message, reason, status, type }));

/** A cluster that was made some time ago and works. */
export const newCluster = (docker = new DockerEngine({ host: createKubernetesHost() })): Cluster => {
  const cluster = new Cluster(docker);
  cluster.use(CONTROLLERS);
  cluster.addNode(NODE, new NodeEngine(NODE));
  cluster.rehearse(AGE, () => {
    const [node] = parseManifest(START) as unknown as Node[];
    node.status!.conditions = nodeConditions(stamp(cluster.now()));
    cluster.add(node);
    for (const o of parseManifest(`${OBJECTS}---${INGRESS_OBJECTS}${RBAC_OBJECTS}`) as unknown as KObject[]) {
      if (o.kind === "Endpoints") cluster.add({ ...o, metadata: { ...o.metadata, namespace: "default" } });
      else create(cluster, o);
    }
  });
  return cluster;
};

export const serializeCluster = (cluster: Cluster): string => JSON.stringify(cluster.snapshot());

/** A cluster of an earlier visit. What cannot be read gives a new one. */
export const loadCluster = (json: string): Cluster => {
  try {
    const data = JSON.parse(json) as ClusterData;
    if (!Array.isArray(data.objects) || data.objects.length === 0) return newCluster();
    const cluster = new Cluster(data.docker ? DockerEngine.deserialize(data.docker) : new DockerEngine({ host: createKubernetesHost() }));
    cluster.use(CONTROLLERS);
    cluster.load(data);
    if (cluster.nodes.size === 0) cluster.addNode(NODE, new NodeEngine(NODE));
    return cluster;
  } catch {
    return newCluster();
  }
};

/** The page shows the cluster: its programs and its clock go on. */
export const openCluster = (cluster: Cluster): void => {
  wakeContainers(cluster);
  cluster.open();
};
export const closeCluster = (cluster: Cluster): void => {
  cluster.close();
  holdContainers(cluster);
  sleep(cluster.docker);
};
