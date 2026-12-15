import type { ImageProcessor } from "@earendil-works/pi-durable/tools";
import { createNodePiImages } from "@earendil-works/pi-durable/images/pi-images/node";

let processor: Promise<ImageProcessor> | undefined;

/** The one image processor of this process (pi-images in a worker thread that exits when idle), for chat attachments and the coding tools alike. */
export const nodeImages = (): Promise<ImageProcessor> => (processor ??= createNodePiImages());
